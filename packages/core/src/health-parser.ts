import {
  normalizeCheck,
  sanitizeCheckName,
  sanitizeContainerSummary,
  sanitizeDiskRootSummary,
  sanitizeDurationMs,
  sanitizeErrorCode,
  type CheckStatus,
  type ContainerSummary,
  type DiskRootSummary,
  type NormalizedCheck,
} from './types.js';

/**
 * Decoupled output parser for `<templateDir>/scripts/healthcheck.sh`.
 *
 * Intentionally separated from subprocess execution so its patterns can be
 * verified and tuned against the exact `client-hub-template` v1.1.0 output
 * once checked on `clienthub-test`.
 *
 * Security invariant:
 * - Only allowlisted operational fields `{ check, status, durationMs, errorCode }` are emitted.
 * - Arbitrary raw output text, prose, or secret-looking values are NEVER copied into results.
 */

const STATUS_MAP: Readonly<Record<string, CheckStatus>> = {
  PASS: 'pass',
  OK: 'pass',
  PASSED: 'pass',
  SUCCESS: 'pass',
  WARN: 'warn',
  WARNING: 'warn',
  FAIL: 'fail',
  FAILED: 'fail',
  ERROR: 'fail',
  ERR: 'fail',
  SKIP: 'skip',
  SKIPPED: 'skip',
};

function mapStatus(raw: string): CheckStatus | null {
  const normalized = STATUS_MAP[raw.trim().toUpperCase()];
  return normalized ?? null;
}

function defaultErrorCodeForStatus(status: CheckStatus): string | null {
  if (status === 'fail') {
    return 'CHECK_FAILED';
  }
  if (status === 'warn') {
    return 'CHECK_WARNING';
  }
  return null;
}

function extractDurationFromTail(tail: string): number {
  const match = /\b(?:duration(?:_ms|Ms)?=)?(\d{1,7})ms\b/i.exec(tail)
    ?? /\bduration(?:_ms|Ms)=(\d{1,7})\b/i.exec(tail);
  if (!match?.[1]) {
    return 0;
  }
  return sanitizeDurationMs(Number(match[1]));
}

function extractExplicitErrorCode(tail: string): string | null {
  const kvMatch = /\b(?:error_code|errorCode|code)=([A-Z][A-Z0-9_]{1,47})\b/.exec(tail);
  if (kvMatch?.[1]) {
    const val = kvMatch[1];
    return val === 'NONE' || val === 'OK' ? null : sanitizeErrorCode(val);
  }
  const parenMatch = /\(([A-Z][A-Z0-9_]{2,47})\)/.exec(tail);
  if (parenMatch?.[1]) {
    const val = parenMatch[1];
    return val === 'NONE' || val === 'OK' ? null : sanitizeErrorCode(val);
  }
  const bracketMatch = /\[([A-Z][A-Z0-9_]{2,47})\]/.exec(tail);
  if (bracketMatch?.[1]) {
    const val = bracketMatch[1];
    return val === 'NONE' || val === 'OK' ? null : sanitizeErrorCode(val);
  }
  return null;
}

function tryParseJsonLine(line: string): NormalizedCheck | null {
  if (!line.startsWith('{') || !line.endsWith('}')) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const rawCheck = typeof obj.check === 'string' ? obj.check : typeof obj.name === 'string' ? obj.name : null;
    const rawStatus = typeof obj.status === 'string' ? mapStatus(obj.status) : null;
    if (!rawCheck || !rawStatus) {
      return null;
    }
    const rawDuration =
      typeof obj.durationMs === 'number'
        ? obj.durationMs
        : typeof obj.duration_ms === 'number'
          ? obj.duration_ms
          : 0;
    const rawErrorCode =
      typeof obj.errorCode === 'string'
        ? obj.errorCode
        : typeof obj.error_code === 'string'
          ? obj.error_code
          : null;

    const cleanCode = rawErrorCode && rawErrorCode.toUpperCase() !== 'NONE'
      ? sanitizeErrorCode(rawErrorCode)
      : defaultErrorCodeForStatus(rawStatus);

    return normalizeCheck({
      check: sanitizeCheckName(rawCheck),
      status: rawStatus,
      durationMs: sanitizeDurationMs(rawDuration),
      errorCode: rawStatus === 'pass' || rawStatus === 'skip' ? null : cleanCode,
    });
  } catch {
    return null;
  }
}

function tryParseKeyValueLine(line: string): NormalizedCheck | null {
  const checkMatch = /\bcheck=([a-zA-Z0-9._:-]{1,64})\b/.exec(line);
  const statusMatch = /\bstatus=([a-zA-Z]+)\b/.exec(line);
  if (!checkMatch?.[1] || !statusMatch?.[1]) {
    return null;
  }
  const status = mapStatus(statusMatch[1]);
  if (!status) {
    return null;
  }
  const durationMs = extractDurationFromTail(line);
  const explicitCode = extractExplicitErrorCode(line);
  return normalizeCheck({
    check: checkMatch[1],
    status,
    durationMs,
    errorCode: status === 'pass' || status === 'skip' ? null : (explicitCode ?? defaultErrorCodeForStatus(status)),
  });
}

function normalizeDiskCheckName(mount: string): string {
  const trimmed = mount.trim();
  if (trimmed === '/' || trimmed.length === 0) {
    return 'disk.root';
  }
  const withoutEdgeSlashes = trimmed.replace(/^\/+|\/+$/g, '');
  if (withoutEdgeSlashes.length === 0) {
    return 'disk.root';
  }
  const cleaned = withoutEdgeSlashes
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned.length > 0 ? `disk.${cleaned}` : 'disk.root';
}

function tryParseDiskLine(line: string): NormalizedCheck | null {
  const diskMatch =
    /^disk\s+([^(:]+?)(?:\s+\([^)]*\))?:\s*(PASS|OK|PASSED|SUCCESS|WARN|WARNING|FAIL|FAILED|ERROR|ERR|SKIP|SKIPPED)\b(.*)$/i.exec(
      line,
    );
  if (!diskMatch?.[1] || !diskMatch[2]) {
    return null;
  }
  const status = mapStatus(diskMatch[2]);
  if (!status) {
    return null;
  }
  const tail = diskMatch[3] ?? '';
  const durationMs = extractDurationFromTail(tail);
  const explicitCode = extractExplicitErrorCode(tail);
  return normalizeCheck({
    check: normalizeDiskCheckName(diskMatch[1]),
    status,
    durationMs,
    errorCode: status === 'pass' || status === 'skip' ? null : (explicitCode ?? defaultErrorCodeForStatus(status)),
  });
}

function tryParseInfoSkipLine(line: string): NormalizedCheck | null {
  if (!/^(?:INFO:|\[INFO\])\s+smart(?:ctl)?\b.*\bskip(?:ped)?\b/i.test(line)) {
    return null;
  }
  return normalizeCheck({
    check: 'smart',
    status: 'skip',
    durationMs: 0,
    errorCode: null,
  });
}

function tryParseBracketOrPrefixLine(line: string): NormalizedCheck | null {
  // Format A: [PASS] check_name ...
  const bracketMatch = /^\[(PASS|OK|PASSED|SUCCESS|WARN|WARNING|FAIL|FAILED|ERROR|ERR|SKIP|SKIPPED)\]\s+([a-zA-Z0-9._:-]{1,64})(.*)$/i.exec(line);
  if (bracketMatch?.[1] && bracketMatch[2]) {
    const status = mapStatus(bracketMatch[1]);
    if (!status) {
      return null;
    }
    const tail = bracketMatch[3] ?? '';
    const durationMs = extractDurationFromTail(tail);
    const explicitCode = extractExplicitErrorCode(tail);
    return normalizeCheck({
      check: bracketMatch[2],
      status,
      durationMs,
      errorCode: status === 'pass' || status === 'skip' ? null : (explicitCode ?? defaultErrorCodeForStatus(status)),
    });
  }

  // Format B: PASS: check_name ...
  const prefixMatch = /^(PASS|OK|PASSED|SUCCESS|WARN|WARNING|FAIL|FAILED|ERROR|ERR|SKIP|SKIPPED):\s*([a-zA-Z0-9._:-]{1,64})(.*)$/i.exec(line);
  if (prefixMatch?.[1] && prefixMatch[2]) {
    const status = mapStatus(prefixMatch[1]);
    if (!status) {
      return null;
    }
    const tail = prefixMatch[3] ?? '';
    const durationMs = extractDurationFromTail(tail);
    const explicitCode = extractExplicitErrorCode(tail);
    return normalizeCheck({
      check: prefixMatch[2],
      status,
      durationMs,
      errorCode: status === 'pass' || status === 'skip' ? null : (explicitCode ?? defaultErrorCodeForStatus(status)),
    });
  }

  // Format C: check_name: PASS ...
  const suffixMatch = /^([a-zA-Z0-9._-]{1,64}):\s*(PASS|OK|PASSED|SUCCESS|WARN|WARNING|FAIL|FAILED|ERROR|ERR|SKIP|SKIPPED)\b(.*)$/i.exec(line);
  if (suffixMatch?.[1] && suffixMatch[2]) {
    const status = mapStatus(suffixMatch[2]);
    if (!status) {
      return null;
    }
    const tail = suffixMatch[3] ?? '';
    const durationMs = extractDurationFromTail(tail);
    const explicitCode = extractExplicitErrorCode(tail);
    return normalizeCheck({
      check: suffixMatch[1],
      status,
      durationMs,
      errorCode: status === 'pass' || status === 'skip' ? null : (explicitCode ?? defaultErrorCodeForStatus(status)),
    });
  }

  return null;
}

export interface ParsedHealthcheckReport {
  checks: NormalizedCheck[];
  containers: ContainerSummary | null;
  diskRoot: DiskRootSummary | null;
}

function extractContainersFromLine(line: string, checkName: string): ContainerSummary | null {
  if (checkName !== 'containers') {
    return null;
  }

  if (line.startsWith('{') && line.endsWith('}')) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (typeof obj.running === 'number' && typeof obj.total === 'number') {
        return sanitizeContainerSummary({ running: obj.running, total: obj.total });
      }
    } catch {
      return null;
    }
  }

  const ratioMatch = /\b(\d{1,5})\s*\/\s*(\d{1,5})\b/.exec(line);
  if (!ratioMatch?.[1] || !ratioMatch[2]) {
    return null;
  }
  return sanitizeContainerSummary({
    running: Number(ratioMatch[1]),
    total: Number(ratioMatch[2]),
  });
}

function extractDiskRootFromLine(line: string, checkName: string): DiskRootSummary | null {
  if (checkName !== 'disk.root' && checkName !== 'disk_root') {
    return null;
  }

  if (line.startsWith('{') && line.endsWith('}')) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (typeof obj.usedPercent === 'number') {
        return sanitizeDiskRootSummary({ usedPercent: obj.usedPercent });
      }
      if (typeof obj.used_percent === 'number') {
        return sanitizeDiskRootSummary({ usedPercent: obj.used_percent });
      }
    } catch {
      return null;
    }
  }

  const diskTailMatch =
    /^disk\s+\/(?:\s+\([^)]*\))?:\s*(?:PASS|OK|PASSED|SUCCESS|WARN|WARNING|FAIL|FAILED|ERROR|ERR|SKIP|SKIPPED)\b(.*)$/i.exec(
      line,
    );
  const targetText = diskTailMatch?.[1] ?? line;
  const pctMatch = /\b(\d{1,3})%/.exec(targetText);
  if (!pctMatch?.[1]) {
    return null;
  }
  return sanitizeDiskRootSummary({ usedPercent: Number(pctMatch[1]) });
}

export function parseHealthcheckReport(
  stdout: string,
  exitCode: number,
  totalDurationMs: number,
): ParsedHealthcheckReport {
  const lines = stdout.split(/\r?\n/);
  const checks: NormalizedCheck[] = [];
  let containers: ContainerSummary | null = null;
  let diskRoot: DiskRootSummary | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }

    const parsed =
      tryParseJsonLine(line) ??
      tryParseKeyValueLine(line) ??
      tryParseDiskLine(line) ??
      tryParseInfoSkipLine(line) ??
      tryParseBracketOrPrefixLine(line);

    if (parsed) {
      if (
        parsed.check === 'smart' &&
        parsed.status === 'skip' &&
        checks.some((c) => c.check === 'smart' && c.status === 'skip')
      ) {
        continue;
      }
      checks.push(parsed);

      if (containers === null) {
        containers = extractContainersFromLine(line, parsed.check);
      }
      if (diskRoot === null) {
        diskRoot = extractDiskRootFromLine(line, parsed.check);
      }
    }
  }

  if (checks.length === 0) {
    checks.push(
      normalizeCheck({
        check: 'healthcheck.script',
        status: exitCode === 0 ? 'pass' : 'fail',
        durationMs: sanitizeDurationMs(totalDurationMs),
        errorCode: exitCode === 0 ? null : 'EXIT_NONZERO',
      }),
    );
  } else if (exitCode !== 0 && !checks.some((c) => c.status === 'fail')) {
    checks.push(
      normalizeCheck({
        check: 'healthcheck.exit',
        status: 'fail',
        durationMs: sanitizeDurationMs(totalDurationMs),
        errorCode: 'EXIT_NONZERO',
      }),
    );
  }

  return {
    checks,
    containers,
    diskRoot,
  };
}

export function parseHealthcheckOutput(
  stdout: string,
  exitCode: number,
  totalDurationMs: number,
): NormalizedCheck[] {
  return parseHealthcheckReport(stdout, exitCode, totalDurationMs).checks;
}
