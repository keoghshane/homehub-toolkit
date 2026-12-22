import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeCheck,
  sanitizeContainerSummary,
  sanitizeDiskRootSummary,
  sanitizeDurationMs,
  sanitizeTemplateCommit,
  sanitizeTemplateVersion,
  type CheckStatus,
  type ContainerSummary,
  type DiskRootSummary,
  type NormalizedCheck,
  type Profile,
  type RunKind,
  type RunStatus,
} from './types.js';

export const DEFAULT_DB_PATH = './data/toolkit.db';

export interface RecordRunInput {
  kind: RunKind;
  templateVersion: string;
  templateCommit: string;
  profile: Profile;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  containers?: ContainerSummary | null;
  diskRoot?: DiskRootSummary | null;
  checks: readonly NormalizedCheck[];
}

export interface RunSummary {
  id: string;
  kind: RunKind;
  templateVersion: string;
  templateCommit: string;
  profile: Profile;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  containers: ContainerSummary | null;
  diskRoot: DiskRootSummary | null;
  checkCount: number;
}

export interface RunDetail extends RunSummary {
  checks: NormalizedCheck[];
}

interface RunRow {
  id: string;
  kind: string;
  template_version: string;
  template_commit: string;
  profile: string;
  status: string;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  containers_running: number | null;
  containers_total: number | null;
  disk_root_used_percent: number | null;
  check_count?: number;
}

interface RunCheckRow {
  check_name: string;
  status: string;
  duration_ms: number;
  error_code: string | null;
}

const VALID_KINDS: ReadonlySet<RunKind> = new Set([
  'preflight',
  'diagnostics',
  'backup_inspect',
  'restore_drill',
  'photo_migration',
  'budget_check',
  'budget_intel',
]);
const VALID_PROFILES: ReadonlySet<Profile> = new Set(['hardware', 'vm']);
const VALID_RUN_STATUSES: ReadonlySet<RunStatus> = new Set(['pass', 'warn', 'fail']);

function mapRunMetrics(row: Pick<RunRow, 'containers_running' | 'containers_total' | 'disk_root_used_percent'>): {
  containers: ContainerSummary | null;
  diskRoot: DiskRootSummary | null;
} {
  const containers =
    typeof row.containers_running === 'number' && typeof row.containers_total === 'number'
      ? sanitizeContainerSummary({ running: row.containers_running, total: row.containers_total })
      : null;
  const diskRoot =
    typeof row.disk_root_used_percent === 'number'
      ? sanitizeDiskRootSummary({ usedPercent: row.disk_root_used_percent })
      : null;
  return { containers, diskRoot };
}

export class RunLogDb {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string = DEFAULT_DB_PATH) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec('PRAGMA foreign_keys = ON;');
    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        template_version TEXT NOT NULL,
        template_commit TEXT NOT NULL,
        profile TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        containers_running INTEGER,
        containers_total INTEGER,
        disk_root_used_percent INTEGER
      );

      CREATE TABLE IF NOT EXISTS run_checks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        check_name TEXT NOT NULL,
        status TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        error_code TEXT,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs(started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_run_checks_run_id ON run_checks(run_id);
    `);

    const columns = this.db.prepare('PRAGMA table_info(runs)').all() as Array<{ name?: string }>;
    const colNames = new Set(columns.map((c) => c.name));
    if (!colNames.has('containers_running')) {
      this.db.exec('ALTER TABLE runs ADD COLUMN containers_running INTEGER;');
    }
    if (!colNames.has('containers_total')) {
      this.db.exec('ALTER TABLE runs ADD COLUMN containers_total INTEGER;');
    }
    if (!colNames.has('disk_root_used_percent')) {
      this.db.exec('ALTER TABLE runs ADD COLUMN disk_root_used_percent INTEGER;');
    }
  }

  /**
   * Persists a run and its allowlisted normalized checks.
   * Zero secret values or raw subprocess output can be stored by schema and sanitizer design.
   */
  public recordRun(input: RecordRunInput): RunDetail {
    const id = randomUUID();
    const kind: RunKind = VALID_KINDS.has(input.kind) ? input.kind : 'preflight';
    const profile: Profile = VALID_PROFILES.has(input.profile) ? input.profile : 'hardware';
    const status: RunStatus = VALID_RUN_STATUSES.has(input.status) ? input.status : 'fail';
    const templateVersion = sanitizeTemplateVersion(input.templateVersion);
    const templateCommit = sanitizeTemplateCommit(input.templateCommit);
    const durationMs = sanitizeDurationMs(input.durationMs);
    const startedAt = new Date(input.startedAt).toISOString();
    const finishedAt = new Date(input.finishedAt).toISOString();
    const containers = sanitizeContainerSummary(input.containers);
    const diskRoot = sanitizeDiskRootSummary(input.diskRoot);
    const normalizedChecks = input.checks.map((c) => normalizeCheck(c));

    const insertRunStmt = this.db.prepare(`
      INSERT INTO runs (
        id,
        kind,
        template_version,
        template_commit,
        profile,
        status,
        started_at,
        finished_at,
        duration_ms,
        containers_running,
        containers_total,
        disk_root_used_percent
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertCheckStmt = this.db.prepare(`
      INSERT INTO run_checks (
        run_id, check_name, status, duration_ms, error_code
      ) VALUES (?, ?, ?, ?, ?)
    `);

    this.db.exec('BEGIN');
    try {
      insertRunStmt.run(
        id,
        kind,
        templateVersion,
        templateCommit,
        profile,
        status,
        startedAt,
        finishedAt,
        durationMs,
        containers ? containers.running : null,
        containers ? containers.total : null,
        diskRoot ? diskRoot.usedPercent : null,
      );

      for (const item of normalizedChecks) {
        insertCheckStmt.run(id, item.check, item.status, item.durationMs, item.errorCode);
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      id,
      kind,
      templateVersion,
      templateCommit,
      profile,
      status,
      startedAt,
      finishedAt,
      durationMs,
      containers,
      diskRoot,
      checkCount: normalizedChecks.length,
      checks: normalizedChecks,
    };
  }

  public listRuns(limit = 50, offset = 0): RunSummary[] {
    const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), 200);
    const safeOffset = Math.max(0, Math.trunc(offset));

    const stmt = this.db.prepare(`
      SELECT
        r.id,
        r.kind,
        r.template_version,
        r.template_commit,
        r.profile,
        r.status,
        r.started_at,
        r.finished_at,
        r.duration_ms,
        r.containers_running,
        r.containers_total,
        r.disk_root_used_percent,
        (SELECT COUNT(*) FROM run_checks rc WHERE rc.run_id = r.id) AS check_count
      FROM runs r
      ORDER BY r.started_at DESC, r.rowid DESC
      LIMIT ? OFFSET ?
    `);

    const rows = stmt.all(safeLimit, safeOffset) as unknown as RunRow[];
    return rows.map((row) => {
      const metrics = mapRunMetrics(row);
      return {
        id: row.id,
        kind: row.kind as RunKind,
        templateVersion: row.template_version,
        templateCommit: row.template_commit,
        profile: row.profile as Profile,
        status: row.status as RunStatus,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
        durationMs: row.duration_ms,
        containers: metrics.containers,
        diskRoot: metrics.diskRoot,
        checkCount: Number(row.check_count ?? 0),
      };
    });
  }

  public getRunById(id: string): RunDetail | null {
    const runStmt = this.db.prepare(`
      SELECT
        id,
        kind,
        template_version,
        template_commit,
        profile,
        status,
        started_at,
        finished_at,
        duration_ms,
        containers_running,
        containers_total,
        disk_root_used_percent
      FROM runs
      WHERE id = ?
    `);
    const row = runStmt.get(id) as unknown as RunRow | undefined;
    if (!row) {
      return null;
    }

    const checksStmt = this.db.prepare(`
      SELECT check_name, status, duration_ms, error_code
      FROM run_checks
      WHERE run_id = ?
      ORDER BY id ASC
    `);
    const checkRows = checksStmt.all(id) as unknown as RunCheckRow[];
    const checks: NormalizedCheck[] = checkRows.map((c) => ({
      check: c.check_name,
      status: c.status as CheckStatus,
      durationMs: c.duration_ms,
      errorCode: c.error_code,
    }));

    const metrics = mapRunMetrics(row);
    return {
      id: row.id,
      kind: row.kind as RunKind,
      templateVersion: row.template_version,
      templateCommit: row.template_commit,
      profile: row.profile as Profile,
      status: row.status as RunStatus,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      durationMs: row.duration_ms,
      containers: metrics.containers,
      diskRoot: metrics.diskRoot,
      checkCount: checks.length,
      checks,
    };
  }

  public close(): void {
    this.db.close();
  }
}
