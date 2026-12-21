import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { normalizeCheck, type CheckStatus, type NormalizedCheck } from './types.js';

export const ALLOWED_REMOTE_RESTIC_SCHEMES = [
  's3',
  'b2',
  'rclone',
  'rest',
  'sftp',
  'gs',
  'azure',
  'swift',
] as const;

const REMOTE_SCHEME_SET: ReadonlySet<string> = new Set(ALLOWED_REMOTE_RESTIC_SCHEMES);

export interface LocalBackupCoverageSummary {
  configured: boolean;
  repoCount: number;
  snapshotCount: number;
  latestSnapshotAt: string | null;
  ageHours: number | null;
  status: CheckStatus;
  errorCode: string | null;
}

export interface OffsiteBackupCoverageSummary {
  configured: boolean;
  configPresent: boolean;
  repoCount: number;
  activePlanCount: number;
  schemes: string[];
  remoteProbed: false;
  status: CheckStatus;
  errorCode: string | null;
}

export interface BackupCoverageSummary {
  local: LocalBackupCoverageSummary;
  offsite: OffsiteBackupCoverageSummary;
}

export interface BackupCoverageOptions {
  effectiveDataDir: string;
  localReposDir?: string;
  backrestConfigPath?: string;
  envLocalReposDir?: string;
  maxAgeHours: number;
  nowMs: number;
}

function isPermissionError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined;
  return code === 'EACCES' || code === 'EPERM';
}

function isNotFoundError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function isResticRepoDir(dirPath: string): Promise<'yes' | 'no' | 'unreadable'> {
  try {
    const [configStat, snapshotsStat, keysStat] = await Promise.all([
      stat(path.join(dirPath, 'config')),
      stat(path.join(dirPath, 'snapshots')),
      stat(path.join(dirPath, 'keys')),
    ]);
    return configStat.isFile() && snapshotsStat.isDirectory() && keysStat.isDirectory() ? 'yes' : 'no';
  } catch (err: unknown) {
    if (isPermissionError(err)) {
      return 'unreadable';
    }
    return 'no';
  }
}

async function inspectLocalRepos(
  options: BackupCoverageOptions,
): Promise<{ summary: LocalBackupCoverageSummary; checks: NormalizedCheck[] }> {
  const start = Date.now();
  const checks: NormalizedCheck[] = [];

  const explicitDir = options.localReposDir?.trim() || options.envLocalReposDir?.trim() || '';
  const candidateDir = explicitDir
    ? path.resolve(explicitDir)
    : path.join(options.effectiveDataDir, 'backrest', 'repos');

  let candidateStat;
  try {
    candidateStat = await stat(candidateDir);
  } catch (err: unknown) {
    if (isPermissionError(err)) {
      checks.push(
        normalizeCheck({
          check: 'backup.local.repo',
          status: 'fail',
          durationMs: Date.now() - start,
          errorCode: 'LOCAL_BACKUP_UNREADABLE',
        }),
      );
      return {
        summary: {
          configured: true,
          repoCount: 0,
          snapshotCount: 0,
          latestSnapshotAt: null,
          ageHours: null,
          status: 'fail',
          errorCode: 'LOCAL_BACKUP_UNREADABLE',
        },
        checks,
      };
    }

    checks.push(
      normalizeCheck({
        check: 'backup.local.repo',
        status: 'skip',
        durationMs: Date.now() - start,
        errorCode: 'LOCAL_BACKUP_NOT_CONFIGURED',
      }),
    );
    return {
      summary: {
        configured: false,
        repoCount: 0,
        snapshotCount: 0,
        latestSnapshotAt: null,
        ageHours: null,
        status: 'skip',
        errorCode: 'LOCAL_BACKUP_NOT_CONFIGURED',
      },
      checks,
    };
  }

  if (!candidateStat.isDirectory()) {
    checks.push(
      normalizeCheck({
        check: 'backup.local.repo',
        status: 'skip',
        durationMs: Date.now() - start,
        errorCode: 'LOCAL_BACKUP_NOT_CONFIGURED',
      }),
    );
    return {
      summary: {
        configured: false,
        repoCount: 0,
        snapshotCount: 0,
        latestSnapshotAt: null,
        ageHours: null,
        status: 'skip',
        errorCode: 'LOCAL_BACKUP_NOT_CONFIGURED',
      },
      checks,
    };
  }

  const repoDirs: string[] = [];
  let sawUnreadableRepo = false;

  const selfCheck = await isResticRepoDir(candidateDir);
  if (selfCheck === 'yes') {
    repoDirs.push(candidateDir);
  } else {
    if (selfCheck === 'unreadable') {
      sawUnreadableRepo = true;
    }
    let childEntries: string[] = [];
    try {
      childEntries = await readdir(candidateDir);
    } catch (err: unknown) {
      if (isPermissionError(err)) {
        sawUnreadableRepo = true;
      }
    }

    for (const entryName of childEntries) {
      if (entryName.startsWith('.')) {
        continue;
      }
      const childPath = path.join(candidateDir, entryName);
      try {
        const childStat = await stat(childPath);
        if (!childStat.isDirectory()) {
          continue;
        }
      } catch (err: unknown) {
        if (isPermissionError(err)) {
          sawUnreadableRepo = true;
        }
        continue;
      }

      const childCheck = await isResticRepoDir(childPath);
      if (childCheck === 'yes') {
        repoDirs.push(childPath);
      } else if (childCheck === 'unreadable') {
        sawUnreadableRepo = true;
      }
    }
  }

  if (repoDirs.length === 0) {
    if (sawUnreadableRepo) {
      checks.push(
        normalizeCheck({
          check: 'backup.local.repo',
          status: 'fail',
          durationMs: Date.now() - start,
          errorCode: 'LOCAL_BACKUP_UNREADABLE',
        }),
      );
      return {
        summary: {
          configured: true,
          repoCount: 0,
          snapshotCount: 0,
          latestSnapshotAt: null,
          ageHours: null,
          status: 'fail',
          errorCode: 'LOCAL_BACKUP_UNREADABLE',
        },
        checks,
      };
    }

    checks.push(
      normalizeCheck({
        check: 'backup.local.repo',
        status: 'skip',
        durationMs: Date.now() - start,
        errorCode: 'LOCAL_BACKUP_NOT_CONFIGURED',
      }),
    );
    return {
      summary: {
        configured: false,
        repoCount: 0,
        snapshotCount: 0,
        latestSnapshotAt: null,
        ageHours: null,
        status: 'skip',
        errorCode: 'LOCAL_BACKUP_NOT_CONFIGURED',
      },
      checks,
    };
  }

  checks.push(
    normalizeCheck({
      check: 'backup.local.repo',
      status: 'pass',
      durationMs: Date.now() - start,
      errorCode: null,
    }),
  );

  // Inspect snapshots/ metadata without requiring restic passwords or decrypting payloads
  const snapStart = Date.now();
  let snapshotCount = 0;
  let latestMtimeMs: number | null = null;
  let snapUnreadable = false;

  for (const repoDir of repoDirs) {
    const snapshotsDir = path.join(repoDir, 'snapshots');
    let entries: string[];
    try {
      entries = await readdir(snapshotsDir);
    } catch (err: unknown) {
      if (isPermissionError(err)) {
        snapUnreadable = true;
      }
      continue;
    }

    for (const entryName of entries) {
      if (entryName.startsWith('.')) {
        continue;
      }
      const entryPath = path.join(snapshotsDir, entryName);
      try {
        const entryStat = await stat(entryPath);
        if (entryStat.isFile()) {
          snapshotCount += 1;
          if (latestMtimeMs === null || entryStat.mtimeMs > latestMtimeMs) {
            latestMtimeMs = entryStat.mtimeMs;
          }
        }
      } catch (err: unknown) {
        if (isPermissionError(err)) {
          snapUnreadable = true;
        }
      }
    }
  }

  if (snapUnreadable && snapshotCount === 0) {
    checks.push(
      normalizeCheck({
        check: 'backup.local.snapshots',
        status: 'fail',
        durationMs: Date.now() - snapStart,
        errorCode: 'LOCAL_BACKUP_UNREADABLE',
      }),
    );
    return {
      summary: {
        configured: true,
        repoCount: repoDirs.length,
        snapshotCount: 0,
        latestSnapshotAt: null,
        ageHours: null,
        status: 'fail',
        errorCode: 'LOCAL_BACKUP_UNREADABLE',
      },
      checks,
    };
  }

  if (snapshotCount === 0 || latestMtimeMs === null) {
    checks.push(
      normalizeCheck({
        check: 'backup.local.snapshots',
        status: 'fail',
        durationMs: Date.now() - snapStart,
        errorCode: 'LOCAL_BACKUP_NO_SNAPSHOTS',
      }),
    );
    return {
      summary: {
        configured: true,
        repoCount: repoDirs.length,
        snapshotCount: 0,
        latestSnapshotAt: null,
        ageHours: null,
        status: 'fail',
        errorCode: 'LOCAL_BACKUP_NO_SNAPSHOTS',
      },
      checks,
    };
  }

  const ageHours = Math.max(0, Number(((options.nowMs - latestMtimeMs) / (1000 * 60 * 60)).toFixed(2)));
  const freshOk = ageHours <= options.maxAgeHours;
  const status: CheckStatus = snapUnreadable ? 'fail' : freshOk ? 'pass' : 'fail';
  const errorCode = snapUnreadable ? 'LOCAL_BACKUP_UNREADABLE' : freshOk ? null : 'BACKUP_STALE';

  checks.push(
    normalizeCheck({
      check: 'backup.local.snapshots',
      status,
      durationMs: Date.now() - snapStart,
      errorCode,
    }),
  );

  return {
    summary: {
      configured: true,
      repoCount: repoDirs.length,
      snapshotCount,
      latestSnapshotAt: new Date(latestMtimeMs).toISOString(),
      ageHours,
      status,
      errorCode,
    },
    checks,
  };
}

function classifyRemoteScheme(uri: unknown): string | null {
  if (typeof uri !== 'string') {
    return null;
  }
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(uri.trim());
  if (!match || !match[1]) {
    return null;
  }
  const scheme = match[1].toLowerCase();
  return REMOTE_SCHEME_SET.has(scheme) ? scheme : null;
}

async function resolveBackrestConfigPath(options: BackupCoverageOptions): Promise<{
  configPath: string | null;
  unreadable: boolean;
}> {
  const candidates = options.backrestConfigPath?.trim()
    ? [path.resolve(options.backrestConfigPath.trim())]
    : [
        path.join(options.effectiveDataDir, 'backrest', 'config', 'config.json'),
        path.join(options.effectiveDataDir, 'backrest', 'config.json'),
      ];

  for (const candidate of candidates) {
    try {
      const fileStat = await stat(candidate);
      if (fileStat.isFile()) {
        return { configPath: candidate, unreadable: false };
      }
    } catch (err: unknown) {
      if (isPermissionError(err)) {
        return { configPath: candidate, unreadable: true };
      }
      if (!isNotFoundError(err)) {
        continue;
      }
    }
  }

  return { configPath: null, unreadable: false };
}

async function inspectOffsiteConfig(
  options: BackupCoverageOptions,
): Promise<{ summary: OffsiteBackupCoverageSummary; checks: NormalizedCheck[] }> {
  const start = Date.now();
  const checks: NormalizedCheck[] = [];

  const resolved = await resolveBackrestConfigPath(options);
  if (!resolved.configPath) {
    checks.push(
      normalizeCheck({
        check: 'backup.offsite.config',
        status: 'skip',
        durationMs: Date.now() - start,
        errorCode: 'OFFSITE_BACKUP_NOT_CONFIGURED',
      }),
    );
    return {
      summary: {
        configured: false,
        configPresent: false,
        repoCount: 0,
        activePlanCount: 0,
        schemes: [],
        remoteProbed: false,
        status: 'skip',
        errorCode: 'OFFSITE_BACKUP_NOT_CONFIGURED',
      },
      checks,
    };
  }

  if (resolved.unreadable) {
    checks.push(
      normalizeCheck({
        check: 'backup.offsite.config',
        status: 'fail',
        durationMs: Date.now() - start,
        errorCode: 'BACKREST_CONFIG_UNREADABLE',
      }),
    );
    return {
      summary: {
        configured: false,
        configPresent: true,
        repoCount: 0,
        activePlanCount: 0,
        schemes: [],
        remoteProbed: false,
        status: 'fail',
        errorCode: 'BACKREST_CONFIG_UNREADABLE',
      },
      checks,
    };
  }

  let rawText: string;
  try {
    rawText = await readFile(resolved.configPath, 'utf8');
  } catch (err: unknown) {
    const errorCode = isPermissionError(err) ? 'BACKREST_CONFIG_UNREADABLE' : 'BACKREST_CONFIG_INVALID';
    checks.push(
      normalizeCheck({
        check: 'backup.offsite.config',
        status: 'fail',
        durationMs: Date.now() - start,
        errorCode,
      }),
    );
    return {
      summary: {
        configured: false,
        configPresent: true,
        repoCount: 0,
        activePlanCount: 0,
        schemes: [],
        remoteProbed: false,
        status: 'fail',
        errorCode,
      },
      checks,
    };
  }

  // Parse strictly in memory; never persist or return URIs, passwords, env vars, or repo IDs.
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    checks.push(
      normalizeCheck({
        check: 'backup.offsite.config',
        status: 'fail',
        durationMs: Date.now() - start,
        errorCode: 'BACKREST_CONFIG_INVALID',
      }),
    );
    return {
      summary: {
        configured: false,
        configPresent: true,
        repoCount: 0,
        activePlanCount: 0,
        schemes: [],
        remoteProbed: false,
        status: 'fail',
        errorCode: 'BACKREST_CONFIG_INVALID',
      },
      checks,
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    checks.push(
      normalizeCheck({
        check: 'backup.offsite.config',
        status: 'fail',
        durationMs: Date.now() - start,
        errorCode: 'BACKREST_CONFIG_INVALID',
      }),
    );
    return {
      summary: {
        configured: false,
        configPresent: true,
        repoCount: 0,
        activePlanCount: 0,
        schemes: [],
        remoteProbed: false,
        status: 'fail',
        errorCode: 'BACKREST_CONFIG_INVALID',
      },
      checks,
    };
  }

  const configObj = parsed as { repos?: unknown; plans?: unknown };
  const rawRepos = Array.isArray(configObj.repos) ? configObj.repos : [];
  const rawPlans = Array.isArray(configObj.plans) ? configObj.plans : [];

  const offsiteRepoIds = new Set<string>();
  const schemeSet = new Set<string>();
  let offsiteRepoCount = 0;

  for (const repo of rawRepos) {
    if (typeof repo !== 'object' || repo === null || Array.isArray(repo)) {
      continue;
    }
    const repoObj = repo as { id?: unknown; uri?: unknown };
    const scheme = classifyRemoteScheme(repoObj.uri);
    if (!scheme) {
      continue;
    }
    offsiteRepoCount += 1;
    schemeSet.add(scheme);
    if (typeof repoObj.id === 'string' && repoObj.id.trim().length > 0) {
      offsiteRepoIds.add(repoObj.id.trim());
    }
  }

  let activePlanCount = 0;
  if (offsiteRepoCount > 0) {
    for (const plan of rawPlans) {
      if (typeof plan !== 'object' || plan === null || Array.isArray(plan)) {
        continue;
      }
      const planObj = plan as { repo?: unknown; disabled?: unknown };
      if (planObj.disabled === true) {
        continue;
      }
      if (typeof planObj.repo === 'string' && offsiteRepoIds.has(planObj.repo.trim())) {
        activePlanCount += 1;
      }
    }
  }

  const schemes = Array.from(schemeSet).sort();

  if (offsiteRepoCount === 0) {
    checks.push(
      normalizeCheck({
        check: 'backup.offsite.config',
        status: 'skip',
        durationMs: Date.now() - start,
        errorCode: 'OFFSITE_BACKUP_NOT_CONFIGURED',
      }),
    );
    return {
      summary: {
        configured: false,
        configPresent: true,
        repoCount: 0,
        activePlanCount: 0,
        schemes: [],
        remoteProbed: false,
        status: 'skip',
        errorCode: 'OFFSITE_BACKUP_NOT_CONFIGURED',
      },
      checks,
    };
  }

  if (activePlanCount === 0) {
    checks.push(
      normalizeCheck({
        check: 'backup.offsite.config',
        status: 'warn',
        durationMs: Date.now() - start,
        errorCode: 'OFFSITE_PLAN_MISSING',
      }),
    );
    return {
      summary: {
        configured: true,
        configPresent: true,
        repoCount: offsiteRepoCount,
        activePlanCount: 0,
        schemes,
        remoteProbed: false,
        status: 'warn',
        errorCode: 'OFFSITE_PLAN_MISSING',
      },
      checks,
    };
  }

  checks.push(
    normalizeCheck({
      check: 'backup.offsite.config',
      status: 'pass',
      durationMs: Date.now() - start,
      errorCode: null,
    }),
  );
  return {
    summary: {
      configured: true,
      configPresent: true,
      repoCount: offsiteRepoCount,
      activePlanCount,
      schemes,
      remoteProbed: false,
      status: 'pass',
      errorCode: null,
    },
    checks,
  };
}

/**
 * Read-only, secret-free inspection of local restic repositories and Backrest offsite configuration.
 * Never probes remote endpoints and never retains URIs, credentials, or repo identifiers.
 */
export async function inspectBackupsCoverage(options: BackupCoverageOptions): Promise<{
  coverage: BackupCoverageSummary;
  checks: NormalizedCheck[];
}> {
  const [localResult, offsiteResult] = await Promise.all([
    inspectLocalRepos(options),
    inspectOffsiteConfig(options),
  ]);

  return {
    coverage: {
      local: localResult.summary,
      offsite: offsiteResult.summary,
    },
    checks: [...localResult.checks, ...offsiteResult.checks],
  };
}
