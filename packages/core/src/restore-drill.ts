import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, constants, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createGunzip } from 'node:zlib';
import { BACKUP_TARGETS, type BackupTargetSpec } from './backup.js';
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
const DEFAULT_RESTORE_TIMEOUT_MS = 120_000;
const DEFAULT_POSTGRES_IMAGE = 'postgres:16-alpine';
const IMAGE_REF_PATTERN = /^[a-z0-9][a-z0-9._/:@-]{1,199}$/i;
const SAFE_DB_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,63}$/;
const PEEK_BYTES_LIMIT = 4096;

export const RESTORE_DRILL_VALIDATION_LEVEL = 'L3_EPHEMERAL_SQL_RESTORE' as const;
export const RESTORE_DRILL_SCOPE =
  'Level 3 ephemeral SQL restore drill ONLY (loads dumps into isolated, network-free tmpfs PostgreSQL containers and counts restored tables). Does NOT boot application containers or prove end-to-end Level 4 application recovery.' as const;

export type RestoreDockerErrorCode =
  | 'DOCKER_NOT_FOUND'
  | 'DOCKER_PERMISSION_DENIED'
  | 'DOCKER_UNAVAILABLE';

export type RestoreSqlErrorCode =
  | 'DOCKER_IMAGE_MISSING'
  | 'CONTAINER_START_FAILED'
  | 'ARCHIVE_CORRUPT'
  | 'SQL_RESTORE_FAILED'
  | 'RESTORE_TIMEOUT'
  | 'ZERO_TABLES_RESTORED';

export class RestoreDrillOverlapError extends Error {
  public readonly errorCode = 'RESTORE_DRILL_ALREADY_RUNNING';

  constructor() {
    super('A restore drill is already in progress');
    this.name = 'RestoreDrillOverlapError';
  }
}

export class RestoreDrillLock {
  private locked = false;

  public tryAcquire(): boolean {
    if (this.locked) {
      return false;
    }
    this.locked = true;
    return true;
  }

  public release(): void {
    this.locked = false;
  }

  public isLocked(): boolean {
    return this.locked;
  }
}

export const defaultRestoreDrillLock = new RestoreDrillLock();

export interface RestoreDrillExecutor {
  checkDockerAvailable(timeoutMs: number): Promise<{
    ok: boolean;
    durationMs: number;
    errorCode: RestoreDockerErrorCode | null;
  }>;
  restoreTargetDump(params: {
    target: 'immich' | 'paperless';
    dumpPath: string;
    image: string;
    isClusterDump: boolean;
    timeoutMs: number;
  }): Promise<{
    ok: boolean;
    tableCount: number | null;
    durationMs: number;
    errorCode: RestoreSqlErrorCode | null;
  }>;
}

export interface RestoreDrillOptions {
  templateDir: string;
  dataDir?: string;
  envFile?: string;
  timeoutMs?: number;
  lock?: RestoreDrillLock;
  executor?: RestoreDrillExecutor;
}

export interface RestoreDrillTargetReport {
  target: 'immich' | 'paperless';
  pattern: string;
  latestFile: string | null;
  image: string;
  isClusterDump: boolean;
  archiveStatus: CheckStatus;
  sqlRestoreStatus: CheckStatus;
  tableCount: number | null;
  durationMs: number;
  status: CheckStatus;
  errorCode: string | null;
}

export interface RestoreDrillResult {
  kind: 'restore_drill';
  templateVersion: string;
  templateCommit: string;
  validationLevel: typeof RESTORE_DRILL_VALIDATION_LEVEL;
  validationScope: typeof RESTORE_DRILL_SCOPE;
  provesSqlRestore: boolean;
  provesApplicationRecovery: false;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  targets: RestoreDrillTargetReport[];
  checks: NormalizedCheck[];
}

function isPermissionError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined;
  return code === 'EACCES' || code === 'EPERM';
}

function sanitizeImageRef(raw: string): string | null {
  let cleaned = raw.trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  const envDefaultMatch = /^\$\{[A-Za-z_][A-Za-z0-9_]*:-([^}]+)\}$/.exec(cleaned);
  if (envDefaultMatch && envDefaultMatch[1]) {
    cleaned = envDefaultMatch[1].trim();
  }
  // Reject unresolved variables or unsafe characters
  if (cleaned.includes('$') || !IMAGE_REF_PATTERN.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * Safely extracts PostgreSQL image tags for Immich and Paperless from a compose.yaml file.
 * Falls back to `postgres:16-alpine` when missing or invalid.
 */
export function extractPostgresImagesFromCompose(composeContent: string): {
  immich: string;
  paperless: string;
} {
  let immich: string | null = null;
  let paperless: string | null = null;

  const lines = composeContent.split(/\r?\n/);
  let inServices = false;
  let servicesIndent = -1;
  let currentService: string | null = null;
  let serviceIndent = -1;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }

    const indent = rawLine.search(/\S/);
    if (!inServices) {
      if (/^services\s*:\s*(?:#.*)?$/.test(trimmed) && indent === 0) {
        inServices = true;
        servicesIndent = indent;
      }
      continue;
    }

    if (indent <= servicesIndent) {
      inServices = false;
      currentService = null;
      continue;
    }

    const serviceHeaderMatch = /^([a-zA-Z0-9._-]+)\s*:\s*(?:#.*)?$/.exec(trimmed);
    if (serviceHeaderMatch && (serviceIndent === -1 || indent === serviceIndent)) {
      serviceIndent = indent;
      currentService = serviceHeaderMatch[1] ?? null;
      continue;
    }

    if (serviceIndent !== -1 && indent <= serviceIndent) {
      if (serviceHeaderMatch) {
        serviceIndent = indent;
        currentService = serviceHeaderMatch[1] ?? null;
      } else {
        currentService = null;
      }
      continue;
    }

    if (currentService && indent > serviceIndent) {
      const imageMatch = /^image\s*:\s*(.+)$/.exec(trimmed);
      if (imageMatch && imageMatch[1]) {
        const valuePart = imageMatch[1].replace(/\s+#.*$/, '').trim();
        const candidate = sanitizeImageRef(valuePart);
        if (!candidate) {
          continue;
        }
        const normalizedService = currentService.toLowerCase();
        if (
          normalizedService === 'immich_postgres' ||
          normalizedService === 'immich-postgres' ||
          normalizedService === 'database'
        ) {
          immich = candidate;
        } else if (
          normalizedService === 'paperless_db' ||
          normalizedService === 'paperless-db' ||
          normalizedService === 'db'
        ) {
          paperless = candidate;
        }
      }
    }
  }

  return {
    immich: immich ?? DEFAULT_POSTGRES_IMAGE,
    paperless: paperless ?? DEFAULT_POSTGRES_IMAGE,
  };
}

function classifyDockerError(rawErr: unknown): RestoreDockerErrorCode {
  const err = (typeof rawErr === 'object' && rawErr !== null ? rawErr : {}) as {
    code?: number | string;
    stderr?: string | Buffer;
  };
  if (err.code === 'ENOENT') {
    return 'DOCKER_NOT_FOUND';
  }
  if (err.code === 'EACCES' || err.code === 'EPERM') {
    return 'DOCKER_PERMISSION_DENIED';
  }
  const stderrText =
    typeof err.stderr === 'string'
      ? err.stderr
      : Buffer.isBuffer(err.stderr)
        ? err.stderr.toString('utf8')
        : '';
  if (/permission denied|got permission denied|eacces|operation not permitted/i.test(stderrText)) {
    return 'DOCKER_PERMISSION_DENIED';
  }
  return 'DOCKER_UNAVAILABLE';
}

async function querySingleDbTableCount(
  containerName: string,
  dbName: string,
  timeoutMs: number,
): Promise<number | null> {
  if (!SAFE_DB_NAME_PATTERN.test(dbName)) {
    return null;
  }
  try {
    const { stdout } = await execFileAsync(
      'docker',
      [
        'exec',
        containerName,
        'psql',
        '-U',
        'postgres',
        '-d',
        dbName,
        '-t',
        '-A',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        "SELECT count(*)::int FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema');",
      ],
      {
        timeout: Math.max(2_000, timeoutMs),
        maxBuffer: 64 * 1024,
        env: minimalSafeSubprocessEnv(),
      },
    );
    const parsed = Number(stdout.trim());
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  } catch {
    return null;
  }
}

async function listNonTemplateDatabases(containerName: string, timeoutMs: number): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      'docker',
      [
        'exec',
        containerName,
        'psql',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-t',
        '-A',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        'SELECT datname FROM pg_database WHERE datistemplate = false;',
      ],
      {
        timeout: Math.max(2_000, timeoutMs),
        maxBuffer: 64 * 1024,
        env: minimalSafeSubprocessEnv(),
      },
    );
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => SAFE_DB_NAME_PATTERN.test(line));
  } catch {
    return [];
  }
}

function streamDumpIntoPsql(params: {
  dumpPath: string;
  containerName: string;
  targetDb: string;
  timeoutMs: number;
}): Promise<{ ok: boolean; errorCode: RestoreSqlErrorCode | null }> {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;

    const readStream = createReadStream(params.dumpPath);
    const gunzip = createGunzip();
    const child = spawn(
      'docker',
      ['exec', '-i', params.containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', params.targetDb],
      {
        env: minimalSafeSubprocessEnv(),
        stdio: ['pipe', 'ignore', 'ignore'],
      },
    );

    const finish = (ok: boolean, errorCode: RestoreSqlErrorCode | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      readStream.destroy();
      gunzip.destroy();
      if (!child.killed && child.exitCode === null) {
        child.kill('SIGTERM');
      }
      resolve({ ok, errorCode });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      finish(false, 'RESTORE_TIMEOUT');
    }, Math.max(1_000, params.timeoutMs));

    readStream.on('error', () => {
      finish(false, 'ARCHIVE_CORRUPT');
    });

    gunzip.on('error', () => {
      finish(false, 'ARCHIVE_CORRUPT');
    });

    // Avoid EPIPE crash if psql exits early on a SQL error
    child.stdin.on('error', () => {
      // Final error code determined on child close
    });

    child.on('error', () => {
      finish(false, 'SQL_RESTORE_FAILED');
    });

    child.on('close', (code) => {
      if (timedOut) {
        finish(false, 'RESTORE_TIMEOUT');
        return;
      }
      if (code === 0) {
        finish(true, null);
      } else {
        finish(false, 'SQL_RESTORE_FAILED');
      }
    });

    readStream.pipe(gunzip).pipe(child.stdin);
  });
}

export function createDockerRestoreExecutor(): RestoreDrillExecutor {
  return {
    async checkDockerAvailable(timeoutMs: number) {
      const start = Date.now();
      try {
        await execFileAsync('docker', ['info', '--format', '{{.ServerVersion}}'], {
          timeout: Math.min(8_000, Math.max(1_000, timeoutMs)),
          maxBuffer: 64 * 1024,
          env: minimalSafeSubprocessEnv(),
        });
        return { ok: true, durationMs: Date.now() - start, errorCode: null };
      } catch (err: unknown) {
        return { ok: false, durationMs: Date.now() - start, errorCode: classifyDockerError(err) };
      }
    },

    async restoreTargetDump(params) {
      const start = Date.now();
      const deadlineMs = start + Math.max(5_000, params.timeoutMs);
      const remainingMs = () => Math.max(0, deadlineMs - Date.now());

      // Never pull images silently from the network during a drill
      try {
        await execFileAsync('docker', ['image', 'inspect', '--format', '{{.Id}}', params.image], {
          timeout: Math.min(8_000, Math.max(1_000, remainingMs())),
          maxBuffer: 64 * 1024,
          env: minimalSafeSubprocessEnv(),
        });
      } catch {
        return { ok: false, tableCount: null, durationMs: Date.now() - start, errorCode: 'DOCKER_IMAGE_MISSING' };
      }

      const containerName = `homehub-toolkit-drill-${randomUUID().slice(0, 12)}`;
      const ephemeralPassword = randomBytes(16).toString('hex');
      let started = false;

      try {
        await execFileAsync(
          'docker',
          [
            'run',
            '-d',
            '--rm',
            '--name',
            containerName,
            '--label',
            'homehub.toolkit.ephemeral=true',
            '--network',
            'none',
            '--tmpfs',
            '/var/lib/postgresql/data:rw,noexec,nosuid',
            '-e',
            'POSTGRES_USER=postgres',
            '-e',
            `POSTGRES_PASSWORD=${ephemeralPassword}`,
            '-e',
            'POSTGRES_DB=drill',
            params.image,
          ],
          {
            timeout: Math.min(15_000, Math.max(2_000, remainingMs())),
            maxBuffer: 64 * 1024,
            env: minimalSafeSubprocessEnv(),
          },
        );
        started = true;

        // Wait for PostgreSQL inside the isolated container to accept connections
        const readyDeadline = Math.min(deadlineMs, Date.now() + Math.min(25_000, remainingMs()));
        let ready = false;
        while (Date.now() < readyDeadline) {
          try {
            await execFileAsync('docker', ['exec', containerName, 'pg_isready', '-U', 'postgres'], {
              timeout: 3_000,
              maxBuffer: 16 * 1024,
              env: minimalSafeSubprocessEnv(),
            });
            ready = true;
            break;
          } catch {
            await new Promise((r) => setTimeout(r, 350));
          }
        }
        if (!ready) {
          return {
            ok: false,
            tableCount: null,
            durationMs: Date.now() - start,
            errorCode: remainingMs() <= 0 ? 'RESTORE_TIMEOUT' : 'CONTAINER_START_FAILED',
          };
        }

        if (remainingMs() < 1_000) {
          return { ok: false, tableCount: null, durationMs: Date.now() - start, errorCode: 'RESTORE_TIMEOUT' };
        }

        const streamResult = await streamDumpIntoPsql({
          dumpPath: params.dumpPath,
          containerName,
          targetDb: params.isClusterDump ? 'postgres' : 'drill',
          timeoutMs: remainingMs(),
        });
        if (!streamResult.ok) {
          return {
            ok: false,
            tableCount: null,
            durationMs: Date.now() - start,
            errorCode: streamResult.errorCode ?? 'SQL_RESTORE_FAILED',
          };
        }

        let totalTables = 0;
        let countedAny = false;
        if (params.isClusterDump) {
          const dbs = await listNonTemplateDatabases(containerName, remainingMs());
          for (const dbName of dbs) {
            const count = await querySingleDbTableCount(containerName, dbName, remainingMs());
            if (count !== null) {
              countedAny = true;
              totalTables += count;
            }
          }
        } else {
          const count = await querySingleDbTableCount(containerName, 'drill', remainingMs());
          if (count !== null) {
            countedAny = true;
            totalTables = count;
          }
        }

        if (!countedAny || totalTables < 1) {
          return {
            ok: false,
            tableCount: countedAny ? totalTables : null,
            durationMs: Date.now() - start,
            errorCode: 'ZERO_TABLES_RESTORED',
          };
        }

        return {
          ok: true,
          tableCount: totalTables,
          durationMs: Date.now() - start,
          errorCode: null,
        };
      } catch {
        return {
          ok: false,
          tableCount: null,
          durationMs: Date.now() - start,
          errorCode: remainingMs() <= 0 ? 'RESTORE_TIMEOUT' : 'CONTAINER_START_FAILED',
        };
      } finally {
        if (started) {
          try {
            await execFileAsync('docker', ['rm', '-f', containerName], {
              timeout: 10_000,
              maxBuffer: 16 * 1024,
              env: minimalSafeSubprocessEnv(),
            });
          } catch {
            // Container may already be removed by --rm
          }
        }
      }
    },
  };
}

async function peekGzipHeader(filePath: string): Promise<{
  ok: boolean;
  isClusterDump: boolean;
  errorCode: 'ARCHIVE_CORRUPT' | 'ARCHIVE_UNREADABLE' | null;
}> {
  try {
    await access(filePath, constants.R_OK);
  } catch (err: unknown) {
    if (isPermissionError(err)) {
      return { ok: false, isClusterDump: false, errorCode: 'ARCHIVE_UNREADABLE' };
    }
    return { ok: false, isClusterDump: false, errorCode: 'ARCHIVE_CORRUPT' };
  }

  return new Promise((resolve) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let collected = 0;

    const readStream = createReadStream(filePath);
    const gunzip = createGunzip();

    const finish = (
      ok: boolean,
      isClusterDump: boolean,
      errorCode: 'ARCHIVE_CORRUPT' | 'ARCHIVE_UNREADABLE' | null,
    ) => {
      if (settled) {
        return;
      }
      settled = true;
      readStream.destroy();
      gunzip.destroy();
      resolve({ ok, isClusterDump, errorCode });
    };

    readStream.on('error', (err: unknown) => {
      finish(false, false, isPermissionError(err) ? 'ARCHIVE_UNREADABLE' : 'ARCHIVE_CORRUPT');
    });

    gunzip.on('error', () => {
      finish(false, false, 'ARCHIVE_CORRUPT');
    });

    gunzip.on('data', (chunk: Buffer) => {
      if (settled) {
        return;
      }
      chunks.push(chunk);
      collected += chunk.length;
      if (collected >= PEEK_BYTES_LIMIT) {
        const text = Buffer.concat(chunks).subarray(0, PEEK_BYTES_LIMIT).toString('utf8');
        finish(true, /PostgreSQL database cluster dump/i.test(text), null);
      }
    });

    gunzip.on('end', () => {
      const text = Buffer.concat(chunks).subarray(0, PEEK_BYTES_LIMIT).toString('utf8');
      finish(true, /PostgreSQL database cluster dump/i.test(text), null);
    });

    readStream.pipe(gunzip);
  });
}

async function resolveDataDir(options: RestoreDrillOptions, resolvedTemplateDir: string): Promise<string> {
  if (options.dataDir && options.dataDir.trim().length > 0) {
    return path.resolve(options.dataDir);
  }
  const envPath = options.envFile ? path.resolve(options.envFile) : path.join(resolvedTemplateDir, '.env');
  try {
    const parsed = await parseEnvFile(envPath);
    const fromEnv = parsed.values.get('HUB_DATA_DIR')?.value.trim();
    if (fromEnv && fromEnv.length > 0) {
      return path.resolve(fromEnv);
    }
  } catch {
    // Fall back to default data dir if .env is absent/unreadable
  }
  return DEFAULT_HUB_DATA_DIR;
}

async function findLatestDumpForTarget(
  dbDumpsDir: string,
  dirEntries: string[],
  spec: BackupTargetSpec,
): Promise<{ name: string; fullPath: string; sizeBytes: number } | null> {
  const candidates: Array<{ name: string; fullPath: string; sizeBytes: number; mtimeMs: number }> = [];
  for (const entryName of dirEntries) {
    if (!spec.pattern.test(entryName)) {
      continue;
    }
    const fullPath = path.join(dbDumpsDir, entryName);
    try {
      const st = await stat(fullPath);
      if (st.isFile()) {
        candidates.push({ name: entryName, fullPath, sizeBytes: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {
      // Ignore unreadable transient entries
    }
  }
  candidates.sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : b.name.localeCompare(a.name)));
  const latest = candidates[0];
  return latest ? { name: latest.name, fullPath: latest.fullPath, sizeBytes: latest.sizeBytes } : null;
}

/**
 * Runs a Level 3 ephemeral SQL restore drill against latest Immich and Paperless dump archives.
 * Uses isolated, network-free tmpfs PostgreSQL containers; never touches live volumes or secrets.
 */
export async function runRestoreDrill(options: RestoreDrillOptions): Promise<RestoreDrillResult> {
  const lock = options.lock ?? defaultRestoreDrillLock;
  if (!lock.tryAcquire()) {
    throw new RestoreDrillOverlapError();
  }

  const startedAtDate = new Date();
  const startMs = startedAtDate.getTime();
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.round(options.timeoutMs)
      : DEFAULT_RESTORE_TIMEOUT_MS;
  const executor = options.executor ?? createDockerRestoreExecutor();

  try {
    const resolvedTemplateDir = path.resolve(options.templateDir);
    const gitInfo = await readTemplateGitInfo(resolvedTemplateDir);
    const effectiveDataDir = await resolveDataDir(options, resolvedTemplateDir);
    const dbDumpsDir = path.join(effectiveDataDir, 'db-dumps');

    let composeImages = { immich: DEFAULT_POSTGRES_IMAGE, paperless: DEFAULT_POSTGRES_IMAGE };
    try {
      const composeText = await readFile(path.join(resolvedTemplateDir, 'compose.yaml'), 'utf8');
      composeImages = extractPostgresImagesFromCompose(composeText);
    } catch {
      // Fallback to default Postgres image if compose.yaml is absent
    }

    const checks: NormalizedCheck[] = [];
    const targets: RestoreDrillTargetReport[] = [];

    const dockerRes = await executor.checkDockerAvailable(timeoutMs);
    checks.push(
      normalizeCheck({
        check: 'restore.docker',
        status: dockerRes.ok ? 'pass' : 'fail',
        durationMs: dockerRes.durationMs,
        errorCode: dockerRes.errorCode,
      }),
    );

    let dirEntries: string[] | null = null;
    try {
      const st = await stat(dbDumpsDir);
      if (st.isDirectory()) {
        dirEntries = await readdir(dbDumpsDir);
      }
    } catch {
      dirEntries = null;
    }

    for (const spec of BACKUP_TARGETS) {
      const image = composeImages[spec.id];

      if (!dirEntries) {
        checks.push(
          normalizeCheck({
            check: `restore.${spec.id}.archive`,
            status: 'fail',
            durationMs: 0,
            errorCode: 'DB_DUMPS_DIR_MISSING',
          }),
        );
        checks.push(
          normalizeCheck({
            check: `restore.${spec.id}.sql`,
            status: 'skip',
            durationMs: 0,
            errorCode: null,
          }),
        );
        targets.push({
          target: spec.id,
          pattern: spec.globLabel,
          latestFile: null,
          image,
          isClusterDump: false,
          archiveStatus: 'fail',
          sqlRestoreStatus: 'skip',
          tableCount: null,
          durationMs: 0,
          status: 'fail',
          errorCode: 'DB_DUMPS_DIR_MISSING',
        });
        continue;
      }

      const latest = await findLatestDumpForTarget(dbDumpsDir, dirEntries, spec);
      if (!latest) {
        checks.push(
          normalizeCheck({
            check: `restore.${spec.id}.archive`,
            status: 'fail',
            durationMs: 0,
            errorCode: 'BACKUP_MISSING',
          }),
        );
        checks.push(
          normalizeCheck({
            check: `restore.${spec.id}.sql`,
            status: 'skip',
            durationMs: 0,
            errorCode: null,
          }),
        );
        targets.push({
          target: spec.id,
          pattern: spec.globLabel,
          latestFile: null,
          image,
          isClusterDump: false,
          archiveStatus: 'fail',
          sqlRestoreStatus: 'skip',
          tableCount: null,
          durationMs: 0,
          status: 'fail',
          errorCode: 'BACKUP_MISSING',
        });
        continue;
      }

      if (latest.sizeBytes < 1) {
        checks.push(
          normalizeCheck({
            check: `restore.${spec.id}.archive`,
            status: 'fail',
            durationMs: 0,
            errorCode: 'BACKUP_EMPTY',
          }),
        );
        checks.push(
          normalizeCheck({
            check: `restore.${spec.id}.sql`,
            status: 'skip',
            durationMs: 0,
            errorCode: null,
          }),
        );
        targets.push({
          target: spec.id,
          pattern: spec.globLabel,
          latestFile: latest.name,
          image,
          isClusterDump: false,
          archiveStatus: 'fail',
          sqlRestoreStatus: 'skip',
          tableCount: null,
          durationMs: 0,
          status: 'fail',
          errorCode: 'BACKUP_EMPTY',
        });
        continue;
      }

      const peekStart = Date.now();
      const peek = await peekGzipHeader(latest.fullPath);
      const peekDuration = Date.now() - peekStart;
      if (!peek.ok) {
        checks.push(
          normalizeCheck({
            check: `restore.${spec.id}.archive`,
            status: 'fail',
            durationMs: peekDuration,
            errorCode: peek.errorCode,
          }),
        );
        checks.push(
          normalizeCheck({
            check: `restore.${spec.id}.sql`,
            status: 'skip',
            durationMs: 0,
            errorCode: null,
          }),
        );
        targets.push({
          target: spec.id,
          pattern: spec.globLabel,
          latestFile: latest.name,
          image,
          isClusterDump: false,
          archiveStatus: 'fail',
          sqlRestoreStatus: 'skip',
          tableCount: null,
          durationMs: peekDuration,
          status: 'fail',
          errorCode: peek.errorCode,
        });
        continue;
      }

      checks.push(
        normalizeCheck({
          check: `restore.${spec.id}.archive`,
          status: 'pass',
          durationMs: peekDuration,
          errorCode: null,
        }),
      );

      if (!dockerRes.ok) {
        checks.push(
          normalizeCheck({
            check: `restore.${spec.id}.sql`,
            status: 'skip',
            durationMs: 0,
            errorCode: null,
          }),
        );
        targets.push({
          target: spec.id,
          pattern: spec.globLabel,
          latestFile: latest.name,
          image,
          isClusterDump: peek.isClusterDump,
          archiveStatus: 'pass',
          sqlRestoreStatus: 'skip',
          tableCount: null,
          durationMs: peekDuration,
          status: 'fail',
          errorCode: dockerRes.errorCode,
        });
        continue;
      }

      const sqlRes = await executor.restoreTargetDump({
        target: spec.id,
        dumpPath: latest.fullPath,
        image,
        isClusterDump: peek.isClusterDump,
        timeoutMs,
      });

      const sqlStatus: CheckStatus = sqlRes.ok ? 'pass' : 'fail';
      checks.push(
        normalizeCheck({
          check: `restore.${spec.id}.sql`,
          status: sqlStatus,
          durationMs: sqlRes.durationMs,
          errorCode: sqlRes.errorCode,
        }),
      );

      targets.push({
        target: spec.id,
        pattern: spec.globLabel,
        latestFile: latest.name,
        image,
        isClusterDump: peek.isClusterDump,
        archiveStatus: 'pass',
        sqlRestoreStatus: sqlStatus,
        tableCount: sqlRes.tableCount,
        durationMs: peekDuration + sqlRes.durationMs,
        status: sqlStatus,
        errorCode: sqlRes.errorCode,
      });
    }

    const finishedAtDate = new Date();
    const status = aggregateRunStatus(checks);
    const provesSqlRestore =
      status === 'pass' &&
      targets.length > 0 &&
      targets.every((t) => t.status === 'pass' && (t.tableCount ?? 0) > 0);

    return {
      kind: 'restore_drill',
      templateVersion: gitInfo.templateVersion,
      templateCommit: gitInfo.templateCommit,
      validationLevel: RESTORE_DRILL_VALIDATION_LEVEL,
      validationScope: RESTORE_DRILL_SCOPE,
      provesSqlRestore,
      provesApplicationRecovery: false,
      status,
      startedAt: startedAtDate.toISOString(),
      finishedAt: finishedAtDate.toISOString(),
      durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
      targets,
      checks,
    };
  } finally {
    lock.release();
  }
}
