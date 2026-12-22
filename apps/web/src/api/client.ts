import type {
  ApiErrorBody,
  BackupInspectRequest,
  BackupInspectResponse,
  DiagnosticsRequest,
  DiagnosticsResponse,
  HealthResponse,
  PreflightRequest,
  PreflightResponse,
  RestoreDrillRequest,
  RestoreDrillResponse,
  RunDetail,
  RunsListResponse,
} from './types';

export class ToolkitApiError extends Error {
  public readonly status: number | null;
  public readonly errorCode: string;
  public readonly isNetworkError: boolean;

  constructor(options: { status: number | null; errorCode: string; isNetworkError: boolean; message: string }) {
    super(options.message);
    this.name = 'ToolkitApiError';
    this.status = options.status;
    this.errorCode = options.errorCode;
    this.isNetworkError = options.isNetworkError;
  }
}

export function describeApiError(err: unknown): { title: string; detail: string; errorCode: string; isUnreachable: boolean } {
  if (err instanceof ToolkitApiError) {
    if (err.isNetworkError) {
      return {
        title: 'API server unreachable on 127.0.0.1:4310',
        detail: 'Start the local API server with `npm run dev:server` and retry.',
        errorCode: err.errorCode,
        isUnreachable: true,
      };
    }
    if (err.errorCode === 'DIAGNOSTICS_ALREADY_RUNNING') {
      return {
        title: 'Diagnostics run already in progress (409)',
        detail: 'Overlap lock is active. Wait for the current diagnostics run to finish before starting another.',
        errorCode: err.errorCode,
        isUnreachable: false,
      };
    }
    if (err.errorCode === 'RESTORE_DRILL_ALREADY_RUNNING') {
      return {
        title: 'Recovery drill already in progress (409)',
        detail: 'Overlap lock is active. Wait for the current Level 3 restore drill to finish before starting another.',
        errorCode: err.errorCode,
        isUnreachable: false,
      };
    }
    if (err.errorCode === 'PHOTO_MIGRATION_ALREADY_RUNNING') {
      return {
        title: 'Photo migration already in progress (409)',
        detail: 'Overlap lock is active. Wait for the current photo copy to finish before starting another.',
        errorCode: err.errorCode,
        isUnreachable: false,
      };
    }
    return {
      title: `Request failed (${err.status ?? 'error'})`,
      detail: err.message,
      errorCode: err.errorCode,
      isUnreachable: false,
    };
  }

  return {
    title: 'Unexpected error',
    detail: err instanceof Error ? err.message : 'Request failed',
    errorCode: 'UNKNOWN_ERROR',
    isUnreachable: false,
  };
}

function cleanOptionalString(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cleanOptionalPositiveNumber(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return value;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ToolkitApiError({
      status: null,
      errorCode: 'SERVER_UNREACHABLE',
      isNetworkError: true,
      message: 'Unable to reach apps/server on 127.0.0.1:4310.',
    });
  }

  const contentType = response.headers.get('content-type') ?? '';
  let parsedBody: unknown = null;
  if (contentType.includes('application/json')) {
    try {
      parsedBody = await response.json();
    } catch {
      parsedBody = null;
    }
  }

  if (!response.ok) {
    const apiBody =
      typeof parsedBody === 'object' && parsedBody !== null && 'errorCode' in parsedBody
        ? (parsedBody as ApiErrorBody)
        : null;

    if (!apiBody?.errorCode && (response.status === 502 || response.status === 503 || response.status === 504)) {
      throw new ToolkitApiError({
        status: response.status,
        errorCode: 'SERVER_UNREACHABLE',
        isNetworkError: true,
        message: 'Vite /api proxy could not reach apps/server on 127.0.0.1:4310.',
      });
    }

    const code = apiBody?.errorCode ?? `HTTP_${response.status}`;
    throw new ToolkitApiError({
      status: response.status,
      errorCode: code,
      isNetworkError: false,
      message: `API responded with ${code}`,
    });
  }

  if (parsedBody === null) {
    throw new ToolkitApiError({
      status: response.status,
      errorCode: 'INVALID_RESPONSE',
      isNetworkError: false,
      message: 'Expected JSON response from server.',
    });
  }

  return parsedBody as T;
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health');
}

export function runPreflight(req: PreflightRequest): Promise<PreflightResponse> {
  const payload: PreflightRequest = {
    templateDir: req.templateDir.trim(),
    ...(cleanOptionalString(req.dataDir) ? { dataDir: cleanOptionalString(req.dataDir) } : {}),
    ...(req.profile ? { profile: req.profile } : {}),
  };

  return requestJson<PreflightResponse>('/api/preflight', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function runDiagnostics(req: DiagnosticsRequest): Promise<DiagnosticsResponse> {
  const timeoutMs = cleanOptionalPositiveNumber(req.timeoutMs);
  const payload: DiagnosticsRequest = {
    templateDir: req.templateDir.trim(),
    ...(req.profile ? { profile: req.profile } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };

  return requestJson<DiagnosticsResponse>('/api/diagnostics/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function runBackupInspect(req: BackupInspectRequest): Promise<BackupInspectResponse> {
  const maxAgeHours = cleanOptionalPositiveNumber(req.maxAgeHours);
  const payload: BackupInspectRequest = {
    templateDir: req.templateDir.trim(),
    ...(cleanOptionalString(req.dataDir) ? { dataDir: cleanOptionalString(req.dataDir) } : {}),
    ...(maxAgeHours !== undefined ? { maxAgeHours } : {}),
  };

  return requestJson<BackupInspectResponse>('/api/backups/inspect', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function runRestoreDrill(req: RestoreDrillRequest): Promise<RestoreDrillResponse> {
  const timeoutMs = cleanOptionalPositiveNumber(req.timeoutMs);
  const payload: RestoreDrillRequest = {
    templateDir: req.templateDir.trim(),
    ...(cleanOptionalString(req.dataDir) ? { dataDir: cleanOptionalString(req.dataDir) } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs: Math.round(timeoutMs) } : {}),
  };

  return requestJson<RestoreDrillResponse>('/api/backups/restore-drill', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function fetchRuns(limit = 50, offset = 0): Promise<RunsListResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  return requestJson<RunsListResponse>(`/api/runs?${params.toString()}`);
}

export function fetchRunById(id: string): Promise<RunDetail> {
  return requestJson<RunDetail>(`/api/runs/${encodeURIComponent(id)}`);
}

export function runPhotoScan(req: { sourceDir: string; computeHashes?: boolean }): Promise<import('./types').PhotoScanResponse> {
  return requestJson('/api/tools/photos/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sourceDir: req.sourceDir.trim(),
      computeHashes: req.computeHashes !== false,
    }),
  });
}

export function runPhotoMigrate(req: {
  sourceDir: string;
  destDir: string;
  layout?: import('./types').PhotoLayout;
}): Promise<import('./types').PhotoMigrateResponse> {
  return requestJson('/api/tools/photos/migrate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sourceDir: req.sourceDir.trim(),
      destDir: req.destDir.trim(),
      ...(req.layout ? { layout: req.layout } : {}),
    }),
  });
}

export function fetchBudgetModel(): Promise<import('./types').BudgetModelBlueprint> {
  return requestJson('/api/tools/budget/model');
}

export function runBudgetAnalyze(req: {
  csvPath?: string;
  csvText?: string;
  startingBalanceCents?: number | null;
  expectedEndingBalanceCents?: number | null;
}): Promise<import('./types').BudgetAnalyzeResponse> {
  return requestJson('/api/tools/budget/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...(cleanOptionalString(req.csvPath) ? { csvPath: cleanOptionalString(req.csvPath) } : {}),
      ...(req.csvText ? { csvText: req.csvText } : {}),
      ...(typeof req.startingBalanceCents === 'number' ? { startingBalanceCents: req.startingBalanceCents } : {}),
      ...(typeof req.expectedEndingBalanceCents === 'number'
        ? { expectedEndingBalanceCents: req.expectedEndingBalanceCents }
        : {}),
    }),
  });
}

export function runBudgetIntel(req: {
  actualDbPath: string;
  overlapDays?: number;
  duplicateWindowDays?: number;
  minRuleOccurrences?: number;
}): Promise<import('./types').BudgetIntelResponse> {
  return requestJson('/api/tools/budget/intelligence', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      actualDbPath: req.actualDbPath.trim(),
      ...(req.overlapDays !== undefined ? { overlapDays: req.overlapDays } : {}),
      ...(req.duplicateWindowDays !== undefined ? { duplicateWindowDays: req.duplicateWindowDays } : {}),
      ...(req.minRuleOccurrences !== undefined ? { minRuleOccurrences: req.minRuleOccurrences } : {}),
    }),
  });
}

export function fetchImmichGoStatus(): Promise<import('./types').ImmichGoStatus> {
  return requestJson('/api/tools/immich/go-check');
}

export function checkImmichApiStatus(req: {
  baseUrl: string;
  apiKey?: string;
}): Promise<import('./types').ImmichStatusResponse> {
  return requestJson('/api/tools/immich/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      baseUrl: req.baseUrl.trim(),
      ...(req.apiKey?.trim() ? { apiKey: req.apiKey.trim() } : {}),
    }),
  });
}

export function fetchMealieStarterPack(): Promise<import('./types').MealieStarterPack> {
  return requestJson('/api/tools/mealie/starter-pack');
}

export function preloadMealieRecipes(req: {
  baseUrl: string;
  apiKey: string;
}): Promise<import('./types').MealiePreloadResult> {
  return requestJson('/api/tools/mealie/preload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      baseUrl: req.baseUrl.trim(),
      apiKey: req.apiKey.trim(),
    }),
  });
}
