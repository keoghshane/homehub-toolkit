import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  aggregateRunStatus,
  minimalSafeSubprocessEnv,
  normalizeCheck,
  type NormalizedCheck,
  type RunStatus,
} from './types.js';

const execFileAsync = promisify(execFile);

export interface ImmichStatusOptions {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
}

export interface ImmichStatusResult {
  reachable: boolean;
  apiKeyProvided: boolean;
  photos: number | null;
  videos: number | null;
  usageBytes: number | null;
  status: RunStatus;
  errorCode: string | null;
  durationMs: number;
  checks: NormalizedCheck[];
}

export interface ImmichGoStatus {
  installed: boolean;
  version: string | null;
  errorCode: string | null;
  suggestedCommand: string;
}

function normalizeHttpBaseUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return null;
    }
    u.username = '';
    u.password = '';
    u.search = '';
    u.hash = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * Checks Immich server ping and (if an ephemeral API key is provided) read-only asset statistics.
 * Never logs, persists, or echoes the API key.
 */
export async function checkImmichStatus(options: ImmichStatusOptions): Promise<ImmichStatusResult> {
  const start = Date.now();
  const checks: NormalizedCheck[] = [];
  const baseUrl = normalizeHttpBaseUrl(options.baseUrl);
  const apiKey = typeof options.apiKey === 'string' && options.apiKey.trim().length > 0 ? options.apiKey.trim() : null;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.min(30_000, Math.round(options.timeoutMs))
      : 8_000;

  if (!baseUrl) {
    checks.push(normalizeCheck({ check: 'immich.ping', status: 'fail', durationMs: 0, errorCode: 'INVALID_URL' }));
    return {
      reachable: false,
      apiKeyProvided: Boolean(apiKey),
      photos: null,
      videos: null,
      usageBytes: null,
      status: 'fail',
      errorCode: 'INVALID_URL',
      durationMs: Date.now() - start,
      checks,
    };
  }

  let reachable = false;
  try {
    const pingStart = Date.now();
    const res = await fetch(`${baseUrl}/api/server/ping`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      reachable = true;
      checks.push(
        normalizeCheck({ check: 'immich.ping', status: 'pass', durationMs: Date.now() - pingStart, errorCode: null }),
      );
    } else {
      checks.push(
        normalizeCheck({
          check: 'immich.ping',
          status: 'fail',
          durationMs: Date.now() - pingStart,
          errorCode: 'IMMICH_PING_FAILED',
        }),
      );
    }
  } catch {
    checks.push(
      normalizeCheck({
        check: 'immich.ping',
        status: 'fail',
        durationMs: Date.now() - start,
        errorCode: 'IMMICH_UNREACHABLE',
      }),
    );
  }

  let photos: number | null = null;
  let videos: number | null = null;
  let usageBytes: number | null = null;
  let errorCode: string | null = reachable ? null : 'IMMICH_UNREACHABLE';

  if (reachable && apiKey) {
    const statsStart = Date.now();
    try {
      const statsRes = await fetch(`${baseUrl}/api/server/statistics`, {
        headers: { 'x-api-key': apiKey },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (statsRes.ok) {
        const json = (await statsRes.json()) as { photos?: unknown; videos?: unknown; usage?: unknown };
        photos = typeof json.photos === 'number' && Number.isInteger(json.photos) ? json.photos : null;
        videos = typeof json.videos === 'number' && Number.isInteger(json.videos) ? json.videos : null;
        usageBytes = typeof json.usage === 'number' && Number.isFinite(json.usage) ? json.usage : null;
        checks.push(
          normalizeCheck({
            check: 'immich.statistics',
            status: 'pass',
            durationMs: Date.now() - statsStart,
            errorCode: null,
          }),
        );
      } else {
        errorCode = statsRes.status === 401 || statsRes.status === 403 ? 'IMMICH_AUTH_FAILED' : 'IMMICH_STATS_FAILED';
        checks.push(
          normalizeCheck({
            check: 'immich.statistics',
            status: 'fail',
            durationMs: Date.now() - statsStart,
            errorCode,
          }),
        );
      }
    } catch {
      errorCode = 'IMMICH_STATS_FAILED';
      checks.push(
        normalizeCheck({
          check: 'immich.statistics',
          status: 'fail',
          durationMs: Date.now() - statsStart,
          errorCode,
        }),
      );
    }
  } else if (reachable) {
    checks.push(normalizeCheck({ check: 'immich.statistics', status: 'skip', durationMs: 0, errorCode: null }));
  }

  return {
    reachable,
    apiKeyProvided: Boolean(apiKey),
    photos,
    videos,
    usageBytes,
    status: aggregateRunStatus(checks),
    errorCode,
    durationMs: Date.now() - start,
    checks,
  };
}

/**
 * Checks whether `immich-go` is installed on PATH for lights-out Google Takeout imports.
 */
export async function detectImmichGo(): Promise<ImmichGoStatus> {
  const suggestedCommand =
    'immich-go upload from-google-photos --server <IMMICH_URL> --api-key <API_KEY> --dry-run /path/to/takeout-*.zip';
  try {
    const { stdout } = await execFileAsync('immich-go', ['version'], {
      timeout: 5_000,
      maxBuffer: 16 * 1024,
      env: minimalSafeSubprocessEnv(),
    });
    const versionMatch = /\bv?\d+\.\d+\.\d+[a-zA-Z0-9.-]*\b/.exec(stdout);
    return {
      installed: true,
      version: versionMatch ? versionMatch[0] : 'detected',
      errorCode: null,
      suggestedCommand,
    };
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: unknown }).code : undefined;
    return {
      installed: false,
      version: null,
      errorCode: code === 'ENOENT' ? 'IMMICH_GO_NOT_INSTALLED' : 'IMMICH_GO_CHECK_FAILED',
      suggestedCommand,
    };
  }
}
