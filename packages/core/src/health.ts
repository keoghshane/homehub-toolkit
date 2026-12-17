import { execFile } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { readTemplateGitInfo } from './git.js';
import { parseHealthcheckReport, type ParsedHealthcheckReport } from './health-parser.js';
import {
  aggregateRunStatus,
  minimalSafeSubprocessEnv,
  normalizeCheck,
  type ContainerSummary,
  type DiskRootSummary,
  type NormalizedCheck,
  type Profile,
  type RunStatus,
} from './types.js';

export { parseHealthcheckOutput, parseHealthcheckReport, type ParsedHealthcheckReport } from './health-parser.js';

const execFileAsync = promisify(execFile);
const DEFAULT_HEALTHCHECK_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BUFFER_BYTES = 512 * 1024;

export class DiagnosticsOverlapError extends Error {
  public readonly errorCode = 'DIAGNOSTICS_ALREADY_RUNNING';

  constructor() {
    super('A diagnostics run is already in progress');
    this.name = 'DiagnosticsOverlapError';
  }
}

export class DiagnosticsLock {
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

export const defaultDiagnosticsLock = new DiagnosticsLock();

export interface DiagnosticsOptions {
  templateDir: string;
  profile?: Profile;
  timeoutMs?: number;
  lock?: DiagnosticsLock;
}

export interface DiagnosticsResult {
  kind: 'diagnostics';
  profile: Profile;
  templateVersion: string;
  templateCommit: string;
  commandArgs: readonly string[];
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  containers: ContainerSummary | null;
  diskRoot: DiskRootSummary | null;
  checks: NormalizedCheck[];
}

export function buildHealthcheckArgs(profile: Profile): readonly string[] {
  return profile === 'vm' ? ['--dry-run', '--skip-smart'] : ['--dry-run'];
}

interface ExecFileErrorShape {
  code?: number | string;
  killed?: boolean;
  signal?: string | null;
  stdout?: string | Buffer;
}

function isTimeoutError(err: ExecFileErrorShape): boolean {
  return err.killed === true || err.code === 'ETIMEDOUT' || err.signal === 'SIGTERM' || err.signal === 'SIGKILL';
}

export async function runDiagnostics(options: DiagnosticsOptions): Promise<DiagnosticsResult> {
  const lock = options.lock ?? defaultDiagnosticsLock;
  if (!lock.tryAcquire()) {
    throw new DiagnosticsOverlapError();
  }

  const startedAtDate = new Date();
  const startMs = startedAtDate.getTime();
  const profile: Profile = options.profile ?? 'hardware';
  const commandArgs = buildHealthcheckArgs(profile);
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.round(options.timeoutMs)
      : DEFAULT_HEALTHCHECK_TIMEOUT_MS;

  try {
    const resolvedTemplateDir = path.resolve(options.templateDir);
    const gitInfo = await readTemplateGitInfo(resolvedTemplateDir);
    const scriptPath = path.resolve(resolvedTemplateDir, 'scripts', 'healthcheck.sh');

    // Ensure script stays strictly inside templateDir/scripts
    const expectedPrefix = path.resolve(resolvedTemplateDir, 'scripts') + path.sep;
    if (!scriptPath.startsWith(expectedPrefix)) {
      const checks = [
        normalizeCheck({
          check: 'healthcheck.script',
          status: 'fail',
          durationMs: Date.now() - startMs,
          errorCode: 'INVALID_SCRIPT_PATH',
        }),
      ];
      const finishedAtDate = new Date();
      return {
        kind: 'diagnostics',
        profile,
        templateVersion: gitInfo.templateVersion,
        templateCommit: gitInfo.templateCommit,
        commandArgs,
        status: aggregateRunStatus(checks),
        startedAt: startedAtDate.toISOString(),
        finishedAt: finishedAtDate.toISOString(),
        durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
        containers: null,
        diskRoot: null,
        checks,
      };
    }

    try {
      const stats = await stat(scriptPath);
      if (!stats.isFile()) {
        throw new Error('NOT_FILE');
      }
    } catch {
      const checks = [
        normalizeCheck({
          check: 'healthcheck.script',
          status: 'fail',
          durationMs: Date.now() - startMs,
          errorCode: 'SCRIPT_NOT_FOUND',
        }),
      ];
      const finishedAtDate = new Date();
      return {
        kind: 'diagnostics',
        profile,
        templateVersion: gitInfo.templateVersion,
        templateCommit: gitInfo.templateCommit,
        commandArgs,
        status: aggregateRunStatus(checks),
        startedAt: startedAtDate.toISOString(),
        finishedAt: finishedAtDate.toISOString(),
        durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
        containers: null,
        diskRoot: null,
        checks,
      };
    }

    try {
      await access(scriptPath, constants.X_OK);
    } catch {
      const checks = [
        normalizeCheck({
          check: 'healthcheck.script',
          status: 'fail',
          durationMs: Date.now() - startMs,
          errorCode: 'SCRIPT_NOT_EXECUTABLE',
        }),
      ];
      const finishedAtDate = new Date();
      return {
        kind: 'diagnostics',
        profile,
        templateVersion: gitInfo.templateVersion,
        templateCommit: gitInfo.templateCommit,
        commandArgs,
        status: aggregateRunStatus(checks),
        startedAt: startedAtDate.toISOString(),
        finishedAt: finishedAtDate.toISOString(),
        durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
        containers: null,
        diskRoot: null,
        checks,
      };
    }

    const execStart = Date.now();
    let parsedReport: ParsedHealthcheckReport;

    try {
      const { stdout } = await execFileAsync(scriptPath, [...commandArgs], {
        cwd: resolvedTemplateDir,
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BUFFER_BYTES,
        env: minimalSafeSubprocessEnv(),
      });
      const execDuration = Date.now() - execStart;
      // Only allowlisted normalized fields and numeric counts are extracted; raw stdout/stderr are discarded.
      parsedReport = parseHealthcheckReport(stdout, 0, execDuration);
    } catch (rawErr: unknown) {
      const execDuration = Date.now() - execStart;
      const err = (typeof rawErr === 'object' && rawErr !== null ? rawErr : {}) as ExecFileErrorShape;

      if (isTimeoutError(err)) {
        parsedReport = {
          checks: [
            normalizeCheck({
              check: 'healthcheck.exec',
              status: 'fail',
              durationMs: execDuration,
              errorCode: 'EXEC_TIMEOUT',
            }),
          ],
          containers: null,
          diskRoot: null,
        };
      } else if (typeof err.code === 'number') {
        const stdoutStr =
          typeof err.stdout === 'string'
            ? err.stdout
            : Buffer.isBuffer(err.stdout)
              ? err.stdout.toString('utf8')
              : '';
        parsedReport = parseHealthcheckReport(stdoutStr, err.code, execDuration);
      } else {
        parsedReport = {
          checks: [
            normalizeCheck({
              check: 'healthcheck.exec',
              status: 'fail',
              durationMs: execDuration,
              errorCode: 'EXEC_FAILED',
            }),
          ],
          containers: null,
          diskRoot: null,
        };
      }
    }

    const finishedAtDate = new Date();
    return {
      kind: 'diagnostics',
      profile,
      templateVersion: gitInfo.templateVersion,
      templateCommit: gitInfo.templateCommit,
      commandArgs,
      status: aggregateRunStatus(parsedReport.checks),
      startedAt: startedAtDate.toISOString(),
      finishedAt: finishedAtDate.toISOString(),
      durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
      containers: parsedReport.containers,
      diskRoot: parsedReport.diskRoot,
      checks: parsedReport.checks,
    };
  } finally {
    lock.release();
  }
}
