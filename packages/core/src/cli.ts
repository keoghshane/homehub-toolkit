#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { inspectBackups } from './backup.js';
import { DEFAULT_DB_PATH, RunLogDb } from './db.js';
import { DiagnosticsOverlapError, runDiagnostics } from './health.js';
import { runPreflight } from './preflight.js';
import { RestoreDrillOverlapError, runRestoreDrill } from './restore-drill.js';
import type { Profile } from './types.js';

function printUsage(): void {
  const usage = [
    'Usage: homehub-toolkit <command> [options]',
    '',
    'Commands:',
    '  preflight       --template <path> [--data-dir <path>] [--vm] [--db <path>]',
    '  diagnostics     --template <path> [--vm] [--timeout-ms <ms>] [--db <path>]',
    '  backup-inspect  --template <path> [--data-dir <path>] [--local-repos-dir <path>] [--backrest-config <path>] [--max-age-hours <h>] [--db <path>]',
    '  restore-drill   --template <path> [--data-dir <path>] [--timeout-ms <ms>] [--db <path>]',
  ].join('\n');
  process.stderr.write(`${usage}\n`);
}

function parsePositiveNumber(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`INVALID_FLAG:${flagName}`);
  }
  return num;
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    printUsage();
    return command ? 0 : 2;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      options: {
        template: { type: 'string' },
        'data-dir': { type: 'string' },
        vm: { type: 'boolean', default: false },
        db: { type: 'string' },
        'timeout-ms': { type: 'string' },
        'max-age-hours': { type: 'string' },
        'local-repos-dir': { type: 'string' },
        'backrest-config': { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    });
  } catch {
    printUsage();
    return 2;
  }

  const templateDir = parsed.values.template;
  if (!templateDir || templateDir.trim().length === 0) {
    process.stderr.write('Error: --template <path> is required\n');
    printUsage();
    return 2;
  }

  const dbPath = parsed.values.db ?? process.env.TOOLKIT_DB_PATH ?? DEFAULT_DB_PATH;
  const profile: Profile = parsed.values.vm ? 'vm' : 'hardware';

  const db = new RunLogDb(dbPath);
  try {
    if (command === 'preflight') {
      const result = await runPreflight({
        templateDir,
        dataDir: parsed.values['data-dir'],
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
      process.stdout.write(`${JSON.stringify({ runId: recorded.id, ...result }, null, 2)}\n`);
      return result.status === 'fail' ? 1 : 0;
    }

    if (command === 'diagnostics') {
      const timeoutMs = parsePositiveNumber(parsed.values['timeout-ms'], '--timeout-ms');
      const result = await runDiagnostics({
        templateDir,
        profile,
        timeoutMs,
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
      process.stdout.write(`${JSON.stringify({ runId: recorded.id, ...result }, null, 2)}\n`);
      return result.status === 'fail' ? 1 : 0;
    }

    if (command === 'backup-inspect') {
      const maxAgeHours = parsePositiveNumber(parsed.values['max-age-hours'], '--max-age-hours');
      const result = await inspectBackups({
        templateDir,
        dataDir: parsed.values['data-dir'],
        localReposDir: parsed.values['local-repos-dir'],
        backrestConfigPath: parsed.values['backrest-config'],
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
      process.stdout.write(`${JSON.stringify({ runId: recorded.id, ...result }, null, 2)}\n`);
      return result.status === 'fail' ? 1 : 0;
    }

    if (command === 'restore-drill') {
      const timeoutMs = parsePositiveNumber(parsed.values['timeout-ms'], '--timeout-ms');
      const result = await runRestoreDrill({
        templateDir,
        dataDir: parsed.values['data-dir'],
        timeoutMs,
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
      process.stdout.write(`${JSON.stringify({ runId: recorded.id, ...result }, null, 2)}\n`);
      return result.status === 'fail' ? 1 : 0;
    }

    process.stderr.write(`Error: Unknown command "${command}"\n`);
    printUsage();
    return 2;
  } catch (err: unknown) {
    if (err instanceof DiagnosticsOverlapError || err instanceof RestoreDrillOverlapError) {
      process.stdout.write(`${JSON.stringify({ errorCode: err.errorCode })}\n`);
      return 1;
    }
    process.stderr.write('Error: Command failed\n');
    return 1;
  } finally {
    db.close();
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('/cli.js') || process.argv[1].endsWith('\\cli.js'));

if (isDirectExecution) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      process.exitCode = 1;
    });
}
