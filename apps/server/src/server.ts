import Fastify, { type FastifyInstance } from 'fastify';
import {
  COMPATIBLE_TEMPLATE_VERSION,
  DEFAULT_DB_PATH,
  DiagnosticsLock,
  DiagnosticsOverlapError,
  PhotoMigrationLock,
  PhotoMigrationOverlapError,
  RestoreDrillLock,
  RestoreDrillOverlapError,
  RunLogDb,
  STANDARD_BUDGET_MODEL,
  TOOLKIT_VERSION,
  analyzeActualBudgetDb,
  analyzeBudgetCsv,
  buildMealieStarterPack,
  checkImmichStatus,
  detectImmichGo,
  inspectBackups,
  migratePhotoLibrary,
  preloadRecipesToMealie,
  runDiagnostics,
  runPreflight,
  runRestoreDrill,
  scanPhotoLibrary,
  type PhotoLayout,
  type Profile,
  type RestoreDrillExecutor,
} from '@homehub-toolkit/core';
import { registerStaticUi, resolveDefaultWebDistDir } from './static.js';

/**
 * Security guardrail: server MUST always bind strictly to IPv4 loopback.
 * Non-loopback host overrides (e.g. TOOLKIT_HOST) are intentionally unsupported.
 */
export const LOOPBACK_HOST = '127.0.0.1' as const;
export const DEFAULT_PORT = 4310;

export interface BuildServerOptions {
  dbPath?: string;
  lock?: DiagnosticsLock;
  restoreLock?: RestoreDrillLock;
  photoLock?: PhotoMigrationLock;
  restoreDrillExecutor?: RestoreDrillExecutor;
  /**
   * Directory containing the prebuilt `apps/web/dist` bundle.
   * Defaults to `TOOLKIT_WEB_DIST` or the workspace `apps/web/dist` if present.
   * Pass `null` to run in API-only mode.
   */
  webDistDir?: string | null;
}

export interface StartServerOptions extends BuildServerOptions {
  port?: number;
}

export interface ServerBundle {
  app: FastifyInstance;
  db: RunLogDb;
  lock: DiagnosticsLock;
  restoreLock: RestoreDrillLock;
  photoLock: PhotoMigrationLock;
  uiServed: boolean;
}

export function resolveToolkitPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.TOOLKIT_PORT;
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_PORT;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error('INVALID_TOOLKIT_PORT');
  }
  return parsed;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function parseTemplateDir(body: Record<string, unknown>): string | null {
  if (typeof body.templateDir !== 'string' || body.templateDir.trim().length === 0) {
    return null;
  }
  return body.templateDir.trim();
}

function parseOptionalString(value: unknown): string | undefined | 'INVALID' {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    return 'INVALID';
  }
  return value.trim();
}

function parseOptionalProfile(value: unknown): Profile | undefined | 'INVALID' {
  if (value === undefined) {
    return undefined;
  }
  if (value === 'hardware' || value === 'vm') {
    return value;
  }
  return 'INVALID';
}

function parseOptionalPositiveNumber(value: unknown): number | undefined | 'INVALID' {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 'INVALID';
  }
  return value;
}

export function buildServer(options: BuildServerOptions = {}): ServerBundle {
  const dbPath = options.dbPath ?? process.env.TOOLKIT_DB_PATH ?? DEFAULT_DB_PATH;
  const db = new RunLogDb(dbPath);
  const lock = options.lock ?? new DiagnosticsLock();
  const restoreLock = options.restoreLock ?? new RestoreDrillLock();
  const photoLock = options.photoLock ?? new PhotoMigrationLock();
  let uiServed = false;

  // Logger disabled so request payloads, env values, or error strings are never written to stdout.
  const app = Fastify({
    logger: false,
    bodyLimit: 64 * 1024,
  });

  app.setErrorHandler((err, _request, reply) => {
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? ((err as { statusCode: number }).statusCode >= 400 && (err as { statusCode: number }).statusCode < 600
            ? (err as { statusCode: number }).statusCode
            : 500)
        : 500;
    const errorCode = statusCode === 400 ? 'INVALID_REQUEST' : 'INTERNAL_ERROR';
    void reply.code(statusCode).send({ errorCode });
  });

  app.setNotFoundHandler((_request, reply) => {
    void reply.code(404).send({ errorCode: 'NOT_FOUND' });
  });

  app.addHook('onClose', async () => {
    db.close();
  });

  app.get('/api/health', async () => {
    return {
      ok: true,
      service: 'homehub-toolkit',
      version: TOOLKIT_VERSION,
      compatibleTemplateVersion: COMPATIBLE_TEMPLATE_VERSION,
      bindHost: LOOPBACK_HOST,
      diagnosticsRunning: lock.isLocked(),
      restoreDrillRunning: restoreLock.isLocked(),
      photoMigrationRunning: photoLock.isLocked(),
      uiServed,
    };
  });

  app.post('/api/preflight', async (request, reply) => {
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const templateDir = parseTemplateDir(body);
    if (!templateDir) {
      return reply.code(400).send({ errorCode: 'MISSING_TEMPLATE_DIR' });
    }
    const dataDir = parseOptionalString(body.dataDir);
    if (dataDir === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_DATA_DIR' });
    }
    const profile = parseOptionalProfile(body.profile);
    if (profile === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_PROFILE' });
    }

    const result = await runPreflight({
      templateDir,
      dataDir,
      profile,
    });

    const recorded = db.recordRun({
      kind: result.kind,
      templateVersion: result.templateVersion,
      templateCommit: result.templateCommit,
      profile: result.profile,
      status: result.status,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      durationMs: result.durationMs,
      checks: result.checks,
    });

    return reply.code(200).send({
      runId: recorded.id,
      ...result,
    });
  });

  app.post('/api/diagnostics/run', async (request, reply) => {
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const templateDir = parseTemplateDir(body);
    if (!templateDir) {
      return reply.code(400).send({ errorCode: 'MISSING_TEMPLATE_DIR' });
    }
    const profile = parseOptionalProfile(body.profile);
    if (profile === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_PROFILE' });
    }
    const timeoutMs = parseOptionalPositiveNumber(body.timeoutMs);
    if (timeoutMs === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_TIMEOUT_MS' });
    }

    try {
      const result = await runDiagnostics({
        templateDir,
        profile,
        timeoutMs,
        lock,
      });

      const recorded = db.recordRun({
        kind: result.kind,
        templateVersion: result.templateVersion,
        templateCommit: result.templateCommit,
        profile: result.profile,
        status: result.status,
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
        durationMs: result.durationMs,
        containers: result.containers,
        diskRoot: result.diskRoot,
        checks: result.checks,
      });

      return reply.code(200).send({
        runId: recorded.id,
        ...result,
      });
    } catch (err: unknown) {
      if (err instanceof DiagnosticsOverlapError) {
        return reply.code(409).send({
          errorCode: err.errorCode,
        });
      }
      throw err;
    }
  });

  app.post('/api/backups/inspect', async (request, reply) => {
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const templateDir = parseTemplateDir(body);
    if (!templateDir) {
      return reply.code(400).send({ errorCode: 'MISSING_TEMPLATE_DIR' });
    }
    const dataDir = parseOptionalString(body.dataDir);
    if (dataDir === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_DATA_DIR' });
    }
    const localReposDir = parseOptionalString(body.localReposDir);
    if (localReposDir === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_LOCAL_REPOS_DIR' });
    }
    const backrestConfigPath = parseOptionalString(body.backrestConfigPath);
    if (backrestConfigPath === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_BACKREST_CONFIG_PATH' });
    }
    const maxAgeHours = parseOptionalPositiveNumber(body.maxAgeHours);
    if (maxAgeHours === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_MAX_AGE_HOURS' });
    }

    const result = await inspectBackups({
      templateDir,
      dataDir,
      localReposDir,
      backrestConfigPath,
      maxAgeHours,
    });

    const recorded = db.recordRun({
      kind: result.kind,
      templateVersion: result.templateVersion,
      templateCommit: result.templateCommit,
      profile: 'hardware',
      status: result.status,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      durationMs: result.durationMs,
      checks: result.checks,
    });

    return reply.code(200).send({
      runId: recorded.id,
      ...result,
    });
  });

  app.post('/api/backups/restore-drill', async (request, reply) => {
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const templateDir = parseTemplateDir(body);
    if (!templateDir) {
      return reply.code(400).send({ errorCode: 'MISSING_TEMPLATE_DIR' });
    }
    const dataDir = parseOptionalString(body.dataDir);
    if (dataDir === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_DATA_DIR' });
    }
    const timeoutMs = parseOptionalPositiveNumber(body.timeoutMs);
    if (timeoutMs === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_TIMEOUT_MS' });
    }

    try {
      const result = await runRestoreDrill({
        templateDir,
        dataDir,
        timeoutMs,
        lock: restoreLock,
        executor: options.restoreDrillExecutor,
      });

      const recorded = db.recordRun({
        kind: result.kind,
        templateVersion: result.templateVersion,
        templateCommit: result.templateCommit,
        profile: 'hardware',
        status: result.status,
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
        durationMs: result.durationMs,
        checks: result.checks,
      });

      return reply.code(200).send({
        runId: recorded.id,
        ...result,
      });
    } catch (err: unknown) {
      if (err instanceof RestoreDrillOverlapError) {
        return reply.code(409).send({
          errorCode: err.errorCode,
        });
      }
      throw err;
    }
  });

  app.post('/api/tools/photos/scan', async (request, reply) => {
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const sourceDir = parseOptionalString(body.sourceDir);
    if (!sourceDir || sourceDir === 'INVALID') {
      return reply.code(400).send({ errorCode: 'MISSING_SOURCE_DIR' });
    }
    const computeHashes = body.computeHashes !== false;

    const result = await scanPhotoLibrary({
      sourceDir,
      computeHashes,
    });

    const recorded = db.recordRun({
      kind: result.kind,
      templateVersion: 'local',
      templateCommit: 'unknown',
      profile: 'hardware',
      status: result.status,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      durationMs: result.durationMs,
      checks: result.checks,
    });

    return reply.code(200).send({
      runId: recorded.id,
      ...result,
    });
  });

  app.post('/api/tools/photos/migrate', async (request, reply) => {
    if (process.env.TOOLKIT_ALLOW_OPERATOR_MUTATIONS !== '1') {
      return reply.code(403).send({
        errorCode: 'OPERATOR_MUTATIONS_DISABLED',
        message: 'Mutating operator workflows are disabled. Set TOOLKIT_ALLOW_OPERATOR_MUTATIONS=1 to enable file copies.',
      });
    }
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const sourceDir = parseOptionalString(body.sourceDir);
    if (!sourceDir || sourceDir === 'INVALID') {
      return reply.code(400).send({ errorCode: 'MISSING_SOURCE_DIR' });
    }
    const destDir = parseOptionalString(body.destDir);
    if (!destDir || destDir === 'INVALID') {
      return reply.code(400).send({ errorCode: 'MISSING_DEST_DIR' });
    }
    const rawLayout = body.layout;
    if (rawLayout !== undefined && rawLayout !== 'preserve' && rawLayout !== 'by-year-month') {
      return reply.code(400).send({ errorCode: 'INVALID_LAYOUT' });
    }
    const layout: PhotoLayout = rawLayout === 'by-year-month' ? 'by-year-month' : 'preserve';

    try {
      const result = await migratePhotoLibrary({
        sourceDir,
        destDir,
        layout,
        lock: photoLock,
      });

      const recorded = db.recordRun({
        kind: result.kind,
        templateVersion: 'local',
        templateCommit: 'unknown',
        profile: 'hardware',
        status: result.status,
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
        durationMs: result.durationMs,
        checks: result.checks,
      });

      return reply.code(200).send({
        runId: recorded.id,
        ...result,
      });
    } catch (err: unknown) {
      if (err instanceof PhotoMigrationOverlapError) {
        return reply.code(409).send({
          errorCode: err.errorCode,
        });
      }
      throw err;
    }
  });

  app.get('/api/tools/budget/model', async (_request, reply) => {
    return reply.code(200).send(STANDARD_BUDGET_MODEL);
  });

  app.post('/api/tools/budget/analyze', { bodyLimit: 6 * 1024 * 1024 }, async (request, reply) => {
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const csvPath = parseOptionalString(body.csvPath);
    if (csvPath === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_CSV_PATH' });
    }
    const csvText = typeof body.csvText === 'string' && body.csvText.length > 0 ? body.csvText : undefined;
    if (!csvPath && !csvText) {
      return reply.code(400).send({ errorCode: 'MISSING_CSV_INPUT' });
    }

    const startingBalanceCents =
      typeof body.startingBalanceCents === 'number' && Number.isInteger(body.startingBalanceCents)
        ? body.startingBalanceCents
        : null;
    const expectedEndingBalanceCents =
      typeof body.expectedEndingBalanceCents === 'number' && Number.isInteger(body.expectedEndingBalanceCents)
        ? body.expectedEndingBalanceCents
        : null;

    const result = await analyzeBudgetCsv({
      csvPath,
      csvText,
      startingBalanceCents,
      expectedEndingBalanceCents,
    });

    const recorded = db.recordRun({
      kind: result.kind,
      templateVersion: 'local',
      templateCommit: 'unknown',
      profile: 'hardware',
      status: result.status,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      durationMs: result.durationMs,
      checks: result.checks,
    });

    return reply.code(200).send({
      runId: recorded.id,
      ...result,
    });
  });

  app.post('/api/tools/budget/intelligence', async (request, reply) => {
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const actualDbPath = parseOptionalString(body.actualDbPath);
    if (!actualDbPath || actualDbPath === 'INVALID') {
      return reply.code(400).send({ errorCode: 'MISSING_ACTUAL_DB_PATH' });
    }
    const overlapDays = parseOptionalPositiveNumber(body.overlapDays);
    if (overlapDays === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_OVERLAP_DAYS' });
    }
    const duplicateWindowDays =
      body.duplicateWindowDays === undefined
        ? undefined
        : typeof body.duplicateWindowDays === 'number' &&
            Number.isFinite(body.duplicateWindowDays) &&
            body.duplicateWindowDays >= 0
          ? body.duplicateWindowDays
          : 'INVALID';
    if (duplicateWindowDays === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_DUPLICATE_WINDOW_DAYS' });
    }
    const minRuleOccurrences = parseOptionalPositiveNumber(body.minRuleOccurrences);
    if (minRuleOccurrences === 'INVALID') {
      return reply.code(400).send({ errorCode: 'INVALID_MIN_RULE_OCCURRENCES' });
    }

    const result = analyzeActualBudgetDb({
      actualDbPath,
      overlapDays,
      duplicateWindowDays,
      minRuleOccurrences: minRuleOccurrences !== undefined ? Math.round(minRuleOccurrences) : undefined,
    });

    const recorded = db.recordRun({
      kind: result.kind,
      templateVersion: 'local',
      templateCommit: 'unknown',
      profile: 'hardware',
      status: result.status,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      durationMs: result.durationMs,
      checks: result.checks,
    });

    return reply.code(200).send({
      runId: recorded.id,
      ...result,
    });
  });

  app.post('/api/tools/immich/status', async (request, reply) => {
    if (process.env.TOOLKIT_ENABLE_OPERATOR_API_CALLS !== '1') {
      return reply.code(403).send({
        errorCode: 'OPERATOR_API_CALLS_DISABLED',
        message: 'Token-bearing API calls are disabled in the web console. Set TOOLKIT_ENABLE_OPERATOR_API_CALLS=1 on the server to enable.',
      });
    }
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const baseUrl = parseOptionalString(body.baseUrl);
    if (!baseUrl || baseUrl === 'INVALID') {
      return reply.code(400).send({ errorCode: 'MISSING_BASE_URL' });
    }
    // Ephemeral API key used strictly in memory; never logged or stored.
    const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim().length > 0 ? body.apiKey.trim() : undefined;
    const result = await checkImmichStatus({ baseUrl, apiKey });
    return reply.code(200).send(result);
  });

  app.get('/api/tools/immich/go-check', async (_request, reply) => {
    const status = await detectImmichGo();
    return reply.code(200).send(status);
  });

  app.get('/api/tools/mealie/starter-pack', async (_request, reply) => {
    return reply.code(200).send(buildMealieStarterPack());
  });

  app.post('/api/tools/mealie/preload', async (request, reply) => {
    if (process.env.TOOLKIT_ENABLE_OPERATOR_API_CALLS !== '1') {
      return reply.code(403).send({
        errorCode: 'OPERATOR_API_CALLS_DISABLED',
        message: 'Token-bearing API calls are disabled in the web console. Set TOOLKIT_ENABLE_OPERATOR_API_CALLS=1 on the server to enable.',
      });
    }
    if (process.env.TOOLKIT_ALLOW_OPERATOR_MUTATIONS !== '1') {
      return reply.code(403).send({
        errorCode: 'OPERATOR_MUTATIONS_DISABLED',
        message: 'Mutating operator workflows are disabled. Set TOOLKIT_ALLOW_OPERATOR_MUTATIONS=1 to enable recipe preloading.',
      });
    }
    const body = asObject(request.body);
    if (!body) {
      return reply.code(400).send({ errorCode: 'INVALID_BODY' });
    }
    const baseUrl = parseOptionalString(body.baseUrl);
    if (!baseUrl || baseUrl === 'INVALID') {
      return reply.code(400).send({ errorCode: 'MISSING_BASE_URL' });
    }
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (!apiKey) {
      return reply.code(400).send({ errorCode: 'MISSING_API_KEY' });
    }
    const result = await preloadRecipesToMealie({ baseUrl, apiKey });
    return reply.code(200).send(result);
  });

  app.get('/api/runs', async (request, reply) => {
    const query = asObject(request.query) ?? {};
    const limitRaw = query.limit !== undefined ? Number(query.limit) : 50;
    const offsetRaw = query.offset !== undefined ? Number(query.offset) : 0;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 50;
    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

    const runs = db.listRuns(limit, offset);
    return reply.code(200).send({ runs });
  });

  app.get('/api/runs/:id', async (request, reply) => {
    const params = asObject(request.params);
    const id = typeof params?.id === 'string' ? params.id.trim() : '';
    if (id.length === 0) {
      return reply.code(400).send({ errorCode: 'INVALID_RUN_ID' });
    }

    const run = db.getRunById(id);
    if (!run) {
      return reply.code(404).send({ errorCode: 'RUN_NOT_FOUND' });
    }

    return reply.code(200).send(run);
  });

  const resolvedWebDistDir =
    options.webDistDir === null
      ? null
      : (options.webDistDir ??
        (process.env.TOOLKIT_WEB_DIST?.trim() ? process.env.TOOLKIT_WEB_DIST.trim() : resolveDefaultWebDistDir()));

  uiServed = registerStaticUi(app, resolvedWebDistDir);

  return { app, db, lock, restoreLock, photoLock, uiServed };
}

/**
 * Starts the Fastify server hard-bound to 127.0.0.1.
 * Port may be overridden via TOOLKIT_PORT (or options.port); host is never overridable.
 */
export async function startServer(options: StartServerOptions = {}): Promise<{
  bundle: ServerBundle;
  address: string;
  port: number;
  host: typeof LOOPBACK_HOST;
}> {
  const port = options.port ?? resolveToolkitPort();
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('INVALID_TOOLKIT_PORT');
  }

  const bundle = buildServer(options);
  const address = await bundle.app.listen({
    host: LOOPBACK_HOST,
    port,
  });

  return {
    bundle,
    address,
    port,
    host: LOOPBACK_HOST,
  };
}
