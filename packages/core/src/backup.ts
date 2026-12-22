import { execFile } from 'node:child_process';
import { access, constants, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  inspectBackupsCoverage,
  type BackupCoverageSummary,
} from './backup-coverage.js';
import { parseEnvFile } from './env.js';
import { readTemplateGitInfo } from './git.js';
import {
  aggregateRunStatus,
  minimalSafeSubprocessEnv,
  normalizeCheck,
  type CheckStatus,
  type NormalizedCheck,
  type RunStatus,
} from './types.js';

const execFileAsync = promisify(execFile);

const DEFAULT_HUB_DATA_DIR = '/srv/hub/data';
const DEFAULT_MAX_AGE_HOURS = 36;
const DEFAULT_MIN_SIZE_BYTES = 1;
const DEFAULT_GZIP_TIMEOUT_MS = 15_000;

export const BACKUP_VALIDATION_LEVEL = 'L1_L2_ARCHIVE_ONLY' as const;
export const BACKUP_VALIDATION_SCOPE =
  'Archive validation ONLY (Level 1 presence/size/freshness + Level 2 gzip integrity). Does NOT prove SQL validity or application recovery (run Recovery test for Level 3 ephemeral SQL restore drill; Level 4 full app recovery is future work).' as const;

export interface BackupTargetSpec {
  id: 'immich' | 'paperless';
  pattern: RegExp;
  globLabel: string;
}

export const BACKUP_TARGETS: readonly BackupTargetSpec[] = [
  {
    id: 'immich',
    pattern: /^immich-postgres-.+\.sql\.gz$/,
    globLabel: 'immich-postgres-*.sql.gz',
  },
  {
    id: 'paperless',
    pattern: /^paperless-db-.+\.sql\.gz$/,
    globLabel: 'paperless-db-*.sql.gz',
  },
];

export interface BackupInspectOptions {
  templateDir: string;
  dataDir?: string;
  envFile?: string;
  localReposDir?: string;
  backrestConfigPath?: string;
  maxAgeHours?: number;
  minSizeBytes?: number;
  gzipTimeoutMs?: number;
  nowMs?: number;
}

export interface BackupTargetReport {
  target: 'immich' | 'paperless';
  pattern: string;
  latestFile: string | null;
  sizeBytes: number | null;
  modifiedAt: string | null;
  ageHours: number | null;
  level1Status: CheckStatus;
  level2Status: CheckStatus;
  status: CheckStatus;
  errorCode: string | null;
}

export interface BackupInspectResult {
  kind: 'backup_inspect';
  templateVersion: string;
  templateCommit: string;
  validationLevel: typeof BACKUP_VALIDATION_LEVEL;
  validationScope: typeof BACKUP_VALIDATION_SCOPE;
  provesApplicationRecovery: false;
  maxAgeHours: number;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  targets: BackupTargetReport[];
  coverage: BackupCoverageSummary;
  checks: NormalizedCheck[];
}

interface CandidateFile {
  name: string;
  fullPath: string;
  sizeBytes: number;
  mtimeMs: number;
}

async function resolveEffectivePaths(
  options: BackupInspectOptions,
  resolvedTemplateDir: string,
): Promise<{ effectiveDataDir: string; envLocalReposDir?: string }> {
  let effectiveDataDir = DEFAULT_HUB_DATA_DIR;
  let envLocalReposDir: string | undefined;

  const envPath = options.envFile ? path.resolve(options.envFile) : path.join(resolvedTemplateDir, '.env');
  try {
    const parsed = await parseEnvFile(envPath);
    const dataFromEnv = parsed.values.get('HUB_DATA_DIR')?.value.trim();
    if (dataFromEnv && dataFromEnv.length > 0) {
      effectiveDataDir = path.resolve(dataFromEnv);
    }
    const reposFromEnv = parsed.values.get('BACKREST_LOCAL_REPOS_DIR')?.value.trim();
    if (reposFromEnv && reposFromEnv.length > 0) {
      envLocalReposDir = reposFromEnv;
    }
  } catch {
    // Fall back to defaults if .env is unreadable
  }

  if (options.dataDir && options.dataDir.trim().length > 0) {
    effectiveDataDir = path.resolve(options.dataDir);
  }

  return { effectiveDataDir, envLocalReposDir };
}

export type GzipErrorCode =
  | 'GZIP_TIMEOUT'
  | 'GZIP_NOT_FOUND'
  | 'ARCHIVE_UNREADABLE'
  | 'ARCHIVE_CORRUPT';

export function classifyGzipError(rawErr: unknown): GzipErrorCode {
  const err = (typeof rawErr === 'object' && rawErr !== null ? rawErr : {}) as {
    killed?: boolean;
    code?: number | string;
    signal?: string | null;
    stderr?: string | Buffer;
  };
  if (err.killed || err.code === 'ETIMEDOUT' || err.signal === 'SIGTERM' || err.signal === 'SIGKILL') {
    return 'GZIP_TIMEOUT';
  }
  if (err.code === 'ENOENT') {
    return 'GZIP_NOT_FOUND';
  }
  if (err.code === 'EACCES' || err.code === 'EPERM') {
    return 'ARCHIVE_UNREADABLE';
  }
  const stderrText =
    typeof err.stderr === 'string'
      ? err.stderr
      : Buffer.isBuffer(err.stderr)
        ? err.stderr.toString('utf8')
        : '';
  if (/permission denied|eacces|operation not permitted/i.test(stderrText)) {
    return 'ARCHIVE_UNREADABLE';
  }
  return 'ARCHIVE_CORRUPT';
}

async function testGzipIntegrity(
  filePath: string,
  timeoutMs: number,
): Promise<{ ok: boolean; durationMs: number; errorCode: GzipErrorCode | null }> {
  const start = Date.now();
  try {
    await execFileAsync('gzip', ['-t', filePath], {
      timeout: timeoutMs,
      maxBuffer: 64 * 1024,
      env: minimalSafeSubprocessEnv(),
    });
    return { ok: true, durationMs: Date.now() - start, errorCode: null };
  } catch (rawErr: unknown) {
    const durationMs = Date.now() - start;
    let errorCode = classifyGzipError(rawErr);
    if (errorCode === 'ARCHIVE_CORRUPT') {
      try {
        await access(filePath, constants.R_OK);
      } catch (accessErr: unknown) {
        const code =
          typeof accessErr === 'object' && accessErr !== null && 'code' in accessErr
            ? (accessErr as { code?: unknown }).code
            : undefined;
        if (code === 'EACCES' || code === 'EPERM') {
          errorCode = 'ARCHIVE_UNREADABLE';
        }
      }
    }
    return { ok: false, durationMs, errorCode };
  }
}

export async function inspectBackups(options: BackupInspectOptions): Promise<BackupInspectResult> {
  const startedAtDate = new Date();
  const startMs = startedAtDate.getTime();
  const nowMs = options.nowMs ?? startMs;
  const maxAgeHours =
    typeof options.maxAgeHours === 'number' && Number.isFinite(options.maxAgeHours) && options.maxAgeHours > 0
      ? options.maxAgeHours
      : DEFAULT_MAX_AGE_HOURS;
  const minSizeBytes =
    typeof options.minSizeBytes === 'number' && Number.isFinite(options.minSizeBytes) && options.minSizeBytes >= 1
      ? Math.round(options.minSizeBytes)
      : DEFAULT_MIN_SIZE_BYTES;
  const gzipTimeoutMs =
    typeof options.gzipTimeoutMs === 'number' && Number.isFinite(options.gzipTimeoutMs) && options.gzipTimeoutMs > 0
      ? Math.round(options.gzipTimeoutMs)
      : DEFAULT_GZIP_TIMEOUT_MS;

  const resolvedTemplateDir = path.resolve(options.templateDir);
  const gitInfo = await readTemplateGitInfo(resolvedTemplateDir);
  const { effectiveDataDir, envLocalReposDir } = await resolveEffectivePaths(options, resolvedTemplateDir);
  const dbDumpsDir = path.join(effectiveDataDir, 'db-dumps');

  const checks: NormalizedCheck[] = [];
  const targets: BackupTargetReport[] = [];

  // Read directory entries
  let dirEntries: string[] | null = null;
  const dirStart = Date.now();
  try {
    const dirStats = await stat(dbDumpsDir);
    if (!dirStats.isDirectory()) {
      checks.push(
        normalizeCheck({
          check: 'backup.db_dumps_dir',
          status: 'fail',
          durationMs: Date.now() - dirStart,
          errorCode: 'DB_DUMPS_NOT_DIRECTORY',
        }),
      );
    } else {
      dirEntries = await readdir(dbDumpsDir);
      checks.push(
        normalizeCheck({
          check: 'backup.db_dumps_dir',
          status: 'pass',
          durationMs: Date.now() - dirStart,
          errorCode: null,
        }),
      );
    }
  } catch {
    checks.push(
      normalizeCheck({
        check: 'backup.db_dumps_dir',
        status: 'fail',
        durationMs: Date.now() - dirStart,
        errorCode: 'DB_DUMPS_DIR_MISSING',
      }),
    );
  }

  for (const spec of BACKUP_TARGETS) {
    if (!dirEntries) {
      targets.push({
        target: spec.id,
        pattern: spec.globLabel,
        latestFile: null,
        sizeBytes: null,
        modifiedAt: null,
        ageHours: null,
        level1Status: 'fail',
        level2Status: 'skip',
        status: 'fail',
        errorCode: 'DB_DUMPS_DIR_MISSING',
      });
      checks.push(
        normalizeCheck({
          check: `backup.${spec.id}.presence`,
          status: 'fail',
          durationMs: 0,
          errorCode: 'DB_DUMPS_DIR_MISSING',
        }),
      );
      checks.push(
        normalizeCheck({
          check: `backup.${spec.id}.integrity`,
          status: 'skip',
          durationMs: 0,
          errorCode: null,
        }),
      );
      continue;
    }

    const candidates: CandidateFile[] = [];
    for (const entryName of dirEntries) {
      if (!spec.pattern.test(entryName)) {
        continue;
      }
      const fullPath = path.join(dbDumpsDir, entryName);
      try {
        const fileStats = await stat(fullPath);
        if (fileStats.isFile()) {
          candidates.push({
            name: entryName,
            fullPath,
            sizeBytes: fileStats.size,
            mtimeMs: fileStats.mtimeMs,
          });
        }
      } catch {
        // Ignore unreadable transient entries
      }
    }

    // Select latest by mtimeMs descending, tie-break by filename descending
    candidates.sort((a, b) => {
      if (b.mtimeMs !== a.mtimeMs) {
        return b.mtimeMs - a.mtimeMs;
      }
      return b.name.localeCompare(a.name);
    });

    const latest = candidates[0];
    if (!latest) {
      targets.push({
        target: spec.id,
        pattern: spec.globLabel,
        latestFile: null,
        sizeBytes: null,
        modifiedAt: null,
        ageHours: null,
        level1Status: 'fail',
        level2Status: 'skip',
        status: 'fail',
        errorCode: 'BACKUP_MISSING',
      });
      checks.push(
        normalizeCheck({
          check: `backup.${spec.id}.presence`,
          status: 'fail',
          durationMs: 0,
          errorCode: 'BACKUP_MISSING',
        }),
      );
      checks.push(
        normalizeCheck({
          check: `backup.${spec.id}.integrity`,
          status: 'skip',
          durationMs: 0,
          errorCode: null,
        }),
      );
      continue;
    }

    checks.push(
      normalizeCheck({
        check: `backup.${spec.id}.presence`,
        status: 'pass',
        durationMs: 0,
        errorCode: null,
      }),
    );

    const sizeOk = latest.sizeBytes >= minSizeBytes;
    checks.push(
      normalizeCheck({
        check: `backup.${spec.id}.size`,
        status: sizeOk ? 'pass' : 'fail',
        durationMs: 0,
        errorCode: sizeOk ? null : 'BACKUP_EMPTY',
      }),
    );

    const ageHours = Math.max(0, Number(((nowMs - latest.mtimeMs) / (1000 * 60 * 60)).toFixed(2)));
    const freshOk = ageHours <= maxAgeHours;
    checks.push(
      normalizeCheck({
        check: `backup.${spec.id}.freshness`,
        status: freshOk ? 'pass' : 'fail',
        durationMs: 0,
        errorCode: freshOk ? null : 'BACKUP_STALE',
      }),
    );

    const level1Status: CheckStatus = sizeOk && freshOk ? 'pass' : 'fail';
    const level1Error = !sizeOk ? 'BACKUP_EMPTY' : !freshOk ? 'BACKUP_STALE' : null;

    // Level 2: gzip -t archive integrity check via execFile with timeout
    let level2Status: CheckStatus;
    let level2Error: string | null = null;
    if (!sizeOk) {
      level2Status = 'fail';
      level2Error = 'ARCHIVE_CORRUPT';
      checks.push(
        normalizeCheck({
          check: `backup.${spec.id}.integrity`,
          status: 'fail',
          durationMs: 0,
          errorCode: 'ARCHIVE_CORRUPT',
        }),
      );
    } else {
      const gzipResult = await testGzipIntegrity(latest.fullPath, gzipTimeoutMs);
      level2Status = gzipResult.ok ? 'pass' : 'fail';
      level2Error = gzipResult.errorCode;
      checks.push(
        normalizeCheck({
          check: `backup.${spec.id}.integrity`,
          status: level2Status,
          durationMs: gzipResult.durationMs,
          errorCode: level2Error,
        }),
      );
    }

    const overallTargetStatus: CheckStatus =
      level1Status === 'pass' && level2Status === 'pass' ? 'pass' : 'fail';
    const targetError = level2Error ?? level1Error;

    targets.push({
      target: spec.id,
      pattern: spec.globLabel,
      latestFile: latest.name,
      sizeBytes: latest.sizeBytes,
      modifiedAt: new Date(latest.mtimeMs).toISOString(),
      ageHours,
      level1Status,
      level2Status,
      status: overallTargetStatus,
      errorCode: targetError,
    });
  }

  const coverageResult = await inspectBackupsCoverage({
    effectiveDataDir,
    localReposDir: options.localReposDir,
    backrestConfigPath: options.backrestConfigPath,
    envLocalReposDir,
    maxAgeHours,
    nowMs,
  });
  checks.push(...coverageResult.checks);

  const finishedAtDate = new Date();
  return {
    kind: 'backup_inspect',
    templateVersion: gitInfo.templateVersion,
    templateCommit: gitInfo.templateCommit,
    validationLevel: BACKUP_VALIDATION_LEVEL,
    validationScope: BACKUP_VALIDATION_SCOPE,
    provesApplicationRecovery: false,
    maxAgeHours,
    status: aggregateRunStatus(checks),
    startedAt: startedAtDate.toISOString(),
    finishedAt: finishedAtDate.toISOString(),
    durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
    targets,
    coverage: coverageResult.coverage,
    checks,
  };
}
