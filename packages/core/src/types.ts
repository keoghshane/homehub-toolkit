export const TOOLKIT_VERSION = '0.1.6';
export const COMPATIBLE_TEMPLATE_VERSION = 'v1.1.1';

export type Profile = 'hardware' | 'vm';
export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';
export type RunStatus = 'pass' | 'warn' | 'fail';
export type RunKind =
  | 'preflight'
  | 'diagnostics'
  | 'backup_inspect'
  | 'restore_drill'
  | 'photo_migration'
  | 'budget_check'
  | 'budget_intel';

/**
 * Strict allowlisted operational check record.
 * Contains zero secret values and zero raw subprocess output.
 */
export interface NormalizedCheck {
  check: string;
  status: CheckStatus;
  durationMs: number;
  errorCode: string | null;
}

export interface ContainerSummary {
  running: number;
  total: number;
}

export interface DiskRootSummary {
  usedPercent: number;
}

export interface TemplateGitInfo {
  templateVersion: string;
  templateCommit: string;
  isGitRepo: boolean;
  isCompatibleTag: boolean;
}

export function sanitizeContainerSummary(
  raw: ContainerSummary | null | undefined,
): ContainerSummary | null {
  if (!raw) {
    return null;
  }
  const { running, total } = raw;
  if (
    !Number.isInteger(running) ||
    !Number.isInteger(total) ||
    running < 0 ||
    total < 0 ||
    running > total ||
    total > 10_000
  ) {
    return null;
  }
  return { running, total };
}

export function sanitizeDiskRootSummary(
  raw: DiskRootSummary | null | undefined,
): DiskRootSummary | null {
  if (!raw) {
    return null;
  }
  const { usedPercent } = raw;
  if (!Number.isInteger(usedPercent) || usedPercent < 0 || usedPercent > 100) {
    return null;
  }
  return { usedPercent };
}

export function sanitizeCheckName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._:-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128);
  return cleaned.length > 0 ? cleaned : 'unnamed_check';
}

export function sanitizeErrorCode(raw: string | null | undefined): string | null {
  if (raw == null) {
    return null;
  }
  const upper = raw.trim().toUpperCase();
  if (/^[A-Z0-9_]{2,64}$/.test(upper)) {
    return upper;
  }
  return 'UNKNOWN_ERROR';
}

export function sanitizeDurationMs(raw: number): number {
  if (!Number.isFinite(raw) || raw < 0) {
    return 0;
  }
  return Math.round(raw);
}

export function sanitizeTemplateVersion(raw: string | null | undefined): string {
  if (!raw) {
    return 'unknown';
  }
  const trimmed = raw.trim();
  if (/^[a-zA-Z0-9._/-]{1,64}$/.test(trimmed)) {
    return trimmed;
  }
  return 'unknown';
}

export function sanitizeTemplateCommit(raw: string | null | undefined): string {
  if (!raw) {
    return 'unknown';
  }
  const trimmed = raw.trim().toLowerCase();
  if (/^[0-9a-f]{7,40}$/.test(trimmed)) {
    return trimmed;
  }
  return 'unknown';
}

export function normalizeCheck(input: NormalizedCheck): NormalizedCheck {
  const validStatuses: ReadonlySet<CheckStatus> = new Set(['pass', 'warn', 'fail', 'skip']);
  const status: CheckStatus = validStatuses.has(input.status) ? input.status : 'fail';
  return {
    check: sanitizeCheckName(input.check),
    status,
    durationMs: sanitizeDurationMs(input.durationMs),
    errorCode: sanitizeErrorCode(input.errorCode),
  };
}

export function aggregateRunStatus(checks: readonly NormalizedCheck[]): RunStatus {
  let hasWarn = false;
  for (const item of checks) {
    if (item.status === 'fail') {
      return 'fail';
    }
    if (item.status === 'warn') {
      hasWarn = true;
    }
  }
  return hasWarn ? 'warn' : 'pass';
}

export function minimalSafeSubprocessEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
  };
}
