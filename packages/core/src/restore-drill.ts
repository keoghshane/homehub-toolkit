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

export interface DetectedPostgresImages {
  immich: string | null;
  paperless: string | null;
}

export interface RestoreDrillExecutor {
  checkDockerAvailable(timeoutMs: number): Promise<{
    ok: boolean;
    durationMs: number;
    errorCode: RestoreDockerErrorCode | null;
  }>;
  hasLocalImage?(image: string, timeoutMs: number): Promise<boolean>;
  detectLocalPostgresImages?(timeoutMs: number): Promise<DetectedPostgresImages>;
  restoreTargetDump(params: {
    target: 'immich' | 'paperless';
    dumpPath: string;
    image: string;
    isClusterDump: boolean;
    extraRoles?: readonly string[];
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

const SAFE_ROLE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/;
const DRILL_ADMIN_USER = 'drill_admin';
const IMMICH_IMAGE_PATTERN = /immich.*postgres|pgvecto|vectorchord/i;
const STANDARD_POSTGRES_IMAGE_PATTERN = /^(?:docker\.io\/library\/)?postgres:/i;

function isInsideDir(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(resolvedRoot + path.sep);
}

/**
 * Extracts nullable PostgreSQL image matches for Immich and Paperless from a compose file.
 */
export function extractComposePostgresMatches(composeContent: string): DetectedPostgresImages {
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
        const isDbToken = /(?:^|[_-])(postgres|pg|db|database)(?:$|[_-])/.test(normalizedService);
        const isImmichService =
          (normalizedService.includes('immich') && isDbToken) ||
          normalizedService === 'database' ||
          IMMICH_IMAGE_PATTERN.test(candidate);
        const isPaperlessService =
          (normalizedService.includes('paperless') && isDbToken) ||
          normalizedService === 'db';

        if (isImmichService && !immich) {
          immich = candidate;
        } else if (isPaperlessService && !paperless) {
          paperless = candidate;
        }
      }
    }
  }

  return { immich, paperless };
}

/**
 * Safely extracts PostgreSQL image tags for Immich and Paperless from a compose.yaml file.
 * Falls back to `postgres:16-alpine` when missing or invalid.
 */
export function extractPostgresImagesFromCompose(composeContent: string): {
  immich: string;
  paperless: string;
} {
  const matches = extractComposePostgresMatches(composeContent);
  return {
    immich: matches.immich ?? DEFAULT_POSTGRES_IMAGE,
    paperless: matches.paperless ?? DEFAULT_POSTGRES_IMAGE,
  };
}

function extractComposeIncludePaths(composeContent: string): string[] {
  const includes: string[] = [];
  const lines = composeContent.split(/\r?\n/);
  let inInclude = false;
  let includeIndent = -1;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    const indent = rawLine.search(/\S/);
    if (!inInclude) {
      if (/^include\s*:\s*(?:#.*)?$/.test(trimmed) && indent === 0) {
        inInclude = true;
        includeIndent = indent;
      }
      continue;
    }
    if (indent <= includeIndent) {
      inInclude = false;
      continue;
    }

    const listMatch = /^-\s*(?:path\s*:\s*)?(.+)$/.exec(trimmed);
    if (listMatch && listMatch[1]) {
      let rel = listMatch[1].replace(/\s+#.*$/, '').trim();
      if ((rel.startsWith('"') && rel.endsWith('"')) || (rel.startsWith("'") && rel.endsWith("'"))) {
        rel = rel.slice(1, -1).trim();
      }
      if (rel.length > 0 && /\.ya?ml$/i.test(rel)) {
        includes.push(rel);
      }
    }
  }

  return includes;
}

async function detectComposePostgresImages(templateDir: string): Promise<DetectedPostgresImages> {
  const result: DetectedPostgresImages = { immich: null, paperless: null };
  const visited = new Set<string>();
  const queue: string[] = [
    'compose.yaml',
    'compose.yml',
    'docker-compose.yaml',
    'docker-compose.yml',
  ].map((name) => path.join(templateDir, name));

  while (queue.length > 0) {
    const candidatePath = queue.shift();
    if (!candidatePath) {
      continue;
    }
    const resolved = path.resolve(candidatePath);
    if (visited.has(resolved) || !isInsideDir(templateDir, resolved)) {
      continue;
    }
    visited.add(resolved);

    let text: string;
    try {
      text = await readFile(resolved, 'utf8');
    } catch {
      continue;
    }

    const matches = extractComposePostgresMatches(text);
    if (!result.immich && matches.immich) {
      result.immich = matches.immich;
    }
    if (!result.paperless && matches.paperless) {
      result.paperless = matches.paperless;
    }
    if (result.immich && result.paperless) {
      break;
    }

    for (const relInclude of extractComposeIncludePaths(text)) {
      const includeResolved = path.resolve(path.dirname(resolved), relInclude);
      if (isInsideDir(templateDir, includeResolved) && !visited.has(includeResolved)) {
        queue.push(includeResolved);
      }
    }
  }

  return result;
}

/**
 * Parses `docker ps -a --format '{{.Names}}\t{{.Image}}'` output to locate local Postgres images.
 */
export function parseDockerContainerImages(stdout: string): DetectedPostgresImages {
  let immich: string | null = null;
  let paperless: string | null = null;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const tabIdx = line.indexOf('\t');
    if (tabIdx <= 0) {
      continue;
    }
    const name = line.slice(0, tabIdx).trim();
    const rawImage = line.slice(tabIdx + 1).trim();
    if (!rawImage || rawImage.includes('<none>')) {
      continue;
    }
    const image = sanitizeImageRef(rawImage);
    if (!image) {
      continue;
    }

    const isImmichContainer =
      /immich.*(postgres|pg|db|database)|(postgres|pg|db|database).*immich/i.test(name) ||
      IMMICH_IMAGE_PATTERN.test(image);
    const isPaperlessContainer =
      /paperless.*(postgres|pg|db|database)|(postgres|pg|db|database).*paperless/i.test(name) &&
      /postgres/i.test(image);

    if (isImmichContainer && !immich) {
      immich = image;
    } else if (isPaperlessContainer && !paperless) {
      paperless = image;
    }
  }

  return { immich, paperless };
}

/**
 * Parses `docker images --format '{{.Repository}}:{{.Tag}}'` output as a secondary cached-image fallback.
 */
export function parseDockerImageList(stdout: string): DetectedPostgresImages {
  let immichSpecialized: string | null = null;
  let firstStandardPostgres: string | null = null;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.includes('<none>')) {
      continue;
    }
    const image = sanitizeImageRef(line);
    if (!image) {
      continue;
    }
    if (IMMICH_IMAGE_PATTERN.test(image) && !immichSpecialized) {
      immichSpecialized = image;
    } else if (STANDARD_POSTGRES_IMAGE_PATTERN.test(image) && !firstStandardPostgres) {
      firstStandardPostgres = image;
    }
  }

  return {
    immich: immichSpecialized ?? firstStandardPostgres,
    paperless: firstStandardPostgres,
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
        DRILL_ADMIN_USER,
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
        DRILL_ADMIN_USER,
        '-d',
        'drill',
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

async function ensureRolesExist(
  containerName: string,
  roles: readonly string[],
  timeoutMs: number,
): Promise<void> {
  const uniqueRoles = new Set<string>(['postgres', 'immich', 'paperless']);
  for (const role of roles) {
    const trimmed = role.trim();
    if (trimmed && trimmed !== DRILL_ADMIN_USER && SAFE_ROLE_NAME_PATTERN.test(trimmed)) {
      uniqueRoles.add(trimmed);
    }
  }

  for (const role of uniqueRoles) {
    if (!SAFE_ROLE_NAME_PATTERN.test(role) || role === DRILL_ADMIN_USER) {
      continue;
    }
    const sql = `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE "${role}" WITH LOGIN SUPERUSER; END IF; END $$;`;
    try {
      await execFileAsync(
        'docker',
        ['exec', containerName, 'psql', '-U', DRILL_ADMIN_USER, '-d', 'drill', '-v', 'ON_ERROR_STOP=1', '-c', sql],
        {
          timeout: Math.max(2_000, Math.min(8_000, timeoutMs)),
          maxBuffer: 16 * 1024,
          env: minimalSafeSubprocessEnv(),
        },
      );
    } catch {
      // Best-effort role pre-creation; restore step reports authoritative failure if needed
    }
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
      ['exec', '-i', params.containerName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', DRILL_ADMIN_USER, '-d', params.targetDb],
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

/**
 * Selects the safe tmpfs mount path for a Postgres image from `Config.Env` and `Config.Volumes`.
 * PostgreSQL 18+ moved `VOLUME` to `/var/lib/postgresql` and `PGDATA` to `/var/lib/postgresql/<major>/docker`.
 */
export function resolvePostgresTmpfsMount(input: {
  image: string;
  env?: readonly string[] | null;
  volumes?: Record<string, unknown> | null;
}): string {
  const envList = Array.isArray(input.env) ? input.env : [];
  let pgMajor: number | null = null;
  let pgData: string | null = null;

  for (const entry of envList) {
    if (typeof entry !== 'string') {
      continue;
    }
    if (entry.startsWith('PG_MAJOR=')) {
      const parsed = Number.parseInt(entry.slice('PG_MAJOR='.length), 10);
      if (Number.isInteger(parsed)) {
        pgMajor = parsed;
      }
    } else if (entry.startsWith('PGDATA=')) {
      pgData = entry.slice('PGDATA='.length).trim();
    }
  }

  const volumeKeys =
    input.volumes && typeof input.volumes === 'object' ? Object.keys(input.volumes) : [];
  const hasRootPgVolume = volumeKeys.includes('/var/lib/postgresql');
  const hasDataSubdirVolume = volumeKeys.includes('/var/lib/postgresql/data');

  if (pgMajor !== null && pgMajor >= 18) {
    return '/var/lib/postgresql';
  }
  if (hasRootPgVolume && !hasDataSubdirVolume) {
    return '/var/lib/postgresql';
  }
  if (pgData && pgData.startsWith('/var/lib/postgresql/') && pgData !== '/var/lib/postgresql/data') {
    return '/var/lib/postgresql';
  }
  if (/(?:^|\/)postgres:(?:1[89]|[2-9]\d)(?:[.-]|@|$)/i.test(input.image)) {
    return '/var/lib/postgresql';
  }

  return '/var/lib/postgresql/data';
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

    async hasLocalImage(image: string, timeoutMs: number): Promise<boolean> {
      const safe = sanitizeImageRef(image);
      if (!safe) {
        return false;
      }
      try {
        await execFileAsync('docker', ['image', 'inspect', '--format', '{{.Id}}', safe], {
          timeout: Math.min(8_000, Math.max(1_000, timeoutMs)),
          maxBuffer: 64 * 1024,
          env: minimalSafeSubprocessEnv(),
        });
        return true;
      } catch {
        return false;
      }
    },

    async detectLocalPostgresImages(timeoutMs: number): Promise<DetectedPostgresImages> {
      const result: DetectedPostgresImages = { immich: null, paperless: null };
      const boundedTimeout = Math.min(8_000, Math.max(1_000, timeoutMs));

      try {
        const { stdout } = await execFileAsync(
          'docker',
          ['ps', '-a', '--format', '{{.Names}}\t{{.Image}}'],
          {
            timeout: boundedTimeout,
            maxBuffer: 256 * 1024,
            env: minimalSafeSubprocessEnv(),
          },
        );
        const fromContainers = parseDockerContainerImages(stdout);
        result.immich = fromContainers.immich;
        result.paperless = fromContainers.paperless;
      } catch {
        // Continue to cached docker images fallback
      }

      if (!result.immich || !result.paperless) {
        try {
          const { stdout } = await execFileAsync(
            'docker',
            ['images', '--format', '{{.Repository}}:{{.Tag}}'],
            {
              timeout: boundedTimeout,
              maxBuffer: 256 * 1024,
              env: minimalSafeSubprocessEnv(),
            },
          );
          const fromImages = parseDockerImageList(stdout);
          if (!result.immich) {
            result.immich = fromImages.immich;
          }
          if (!result.paperless) {
            result.paperless = fromImages.paperless;
          }
        } catch {
          // Return whatever was discovered
        }
      }

      return result;
    },

    async restoreTargetDump(params) {
      const start = Date.now();
      const deadlineMs = start + Math.max(5_000, params.timeoutMs);
      const remainingMs = () => Math.max(0, deadlineMs - Date.now());

      // Never pull images silently from the network during a drill.
      // Inspect Env and Volumes in the same call so PG 18+ gets the right tmpfs mount.
      let tmpfsMountPath = '/var/lib/postgresql/data';
      try {
        const { stdout } = await execFileAsync(
          'docker',
          ['image', 'inspect', '--format', '{{json .Config}}', params.image],
          {
            timeout: Math.min(8_000, Math.max(1_000, remainingMs())),
            maxBuffer: 64 * 1024,
            env: minimalSafeSubprocessEnv(),
          },
        );
        try {
          const parsedConfig = JSON.parse(stdout) as {
            Env?: string[] | null;
            Volumes?: Record<string, unknown> | null;
          };
          tmpfsMountPath = resolvePostgresTmpfsMount({
            image: params.image,
            env: parsedConfig.Env,
            volumes: parsedConfig.Volumes,
          });
        } catch {
          tmpfsMountPath = resolvePostgresTmpfsMount({ image: params.image });
        }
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
            `${tmpfsMountPath}:rw,noexec,nosuid`,
            '-e',
            `POSTGRES_USER=${DRILL_ADMIN_USER}`,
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
            await execFileAsync('docker', ['exec', containerName, 'pg_isready', '-U', DRILL_ADMIN_USER, '-d', 'drill'], {
              timeout: 3_000,
              maxBuffer: 16 * 1024,
              env: minimalSafeSubprocessEnv(),
            });
            ready = true;
            break;
          } catch {
            // Fail fast if the ephemeral container exited during initdb/entrypoint
            try {
              const { stdout: runningState } = await execFileAsync(
                'docker',
                ['inspect', '--format', '{{.State.Running}}', containerName],
                {
                  timeout: 2_000,
                  maxBuffer: 4 * 1024,
                  env: minimalSafeSubprocessEnv(),
                },
              );
              if (runningState.trim() !== 'true') {
                started = false;
                break;
              }
            } catch {
              // --rm already cleaned up the exited container
              started = false;
              break;
            }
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

        // Pre-create expected roles for non-cluster dumps so ALTER ... OWNER TO succeeds cleanly.
        if (!params.isClusterDump) {
          await ensureRolesExist(containerName, params.extraRoles ?? [], remainingMs());
        }

        // Connect as drill_admin on drill db so pg_dumpall DROP/CREATE ROLE postgres does not collide.
        const streamResult = await streamDumpIntoPsql({
          dumpPath: params.dumpPath,
          containerName,
          targetDb: 'drill',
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

interface EnvMetadata {
  effectiveDataDir: string;
  immichDbUser: string | null;
  paperlessDbUser: string | null;
}

async function resolveEnvMetadata(
  options: RestoreDrillOptions,
  resolvedTemplateDir: string,
): Promise<EnvMetadata> {
  const explicitDataDir =
    options.dataDir && options.dataDir.trim().length > 0 ? path.resolve(options.dataDir) : null;
  let effectiveDataDir = explicitDataDir ?? DEFAULT_HUB_DATA_DIR;
  let immichDbUser: string | null = null;
  let paperlessDbUser: string | null = null;

  const envPath = options.envFile ? path.resolve(options.envFile) : path.join(resolvedTemplateDir, '.env');
  try {
    const parsed = await parseEnvFile(envPath);
    if (!explicitDataDir) {
      const fromEnv = parsed.values.get('HUB_DATA_DIR')?.value.trim();
      if (fromEnv && fromEnv.length > 0) {
        effectiveDataDir = path.resolve(fromEnv);
      }
    }
    const rawImmichUser = parsed.values.get('IMMICH_DB_USERNAME')?.value.trim();
    if (rawImmichUser && SAFE_ROLE_NAME_PATTERN.test(rawImmichUser)) {
      immichDbUser = rawImmichUser;
    }
    const rawPaperlessUser = parsed.values.get('PAPERLESS_DB_USER')?.value.trim();
    if (rawPaperlessUser && SAFE_ROLE_NAME_PATTERN.test(rawPaperlessUser)) {
      paperlessDbUser = rawPaperlessUser;
    }
  } catch {
    // Fall back to defaults if .env is absent/unreadable
  }

  return { effectiveDataDir, immichDbUser, paperlessDbUser };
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
    const envMeta = await resolveEnvMetadata(options, resolvedTemplateDir);
    const dbDumpsDir = path.join(envMeta.effectiveDataDir, 'db-dumps');

    const composeMatches = await detectComposePostgresImages(resolvedTemplateDir);
    let cachedDetectedImages: DetectedPostgresImages | null = null;
    const getDetectedImages = async (): Promise<DetectedPostgresImages> => {
      if (cachedDetectedImages !== null) {
        return cachedDetectedImages;
      }
      if (!executor.detectLocalPostgresImages) {
        cachedDetectedImages = { immich: null, paperless: null };
        return cachedDetectedImages;
      }
      cachedDetectedImages = await executor.detectLocalPostgresImages(timeoutMs);
      return cachedDetectedImages;
    };

    const resolveTargetImage = async (targetId: 'immich' | 'paperless', dockerOk: boolean): Promise<string> => {
      const composeCandidate = composeMatches[targetId];
      if (!dockerOk) {
        return composeCandidate ?? DEFAULT_POSTGRES_IMAGE;
      }
      if (composeCandidate) {
        if (!executor.hasLocalImage) {
          return composeCandidate;
        }
        const existsLocally = await executor.hasLocalImage(composeCandidate, timeoutMs);
        if (existsLocally) {
          return composeCandidate;
        }
        const detected = await getDetectedImages();
        return detected[targetId] ?? composeCandidate;
      }
      const detected = await getDetectedImages();
      return detected[targetId] ?? DEFAULT_POSTGRES_IMAGE;
    };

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
      const initialImage = composeMatches[spec.id] ?? DEFAULT_POSTGRES_IMAGE;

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
          image: initialImage,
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
          image: initialImage,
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
          image: initialImage,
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
          image: initialImage,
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
          image: initialImage,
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

      const image = await resolveTargetImage(spec.id, dockerRes.ok);
      const extraRoles =
        spec.id === 'immich'
          ? envMeta.immichDbUser
            ? [envMeta.immichDbUser]
            : []
          : envMeta.paperlessDbUser
            ? [envMeta.paperlessDbUser]
            : [];

      const sqlRes = await executor.restoreTargetDump({
        target: spec.id,
        dumpPath: latest.fullPath,
        image,
        isClusterDump: peek.isClusterDump,
        extraRoles,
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
