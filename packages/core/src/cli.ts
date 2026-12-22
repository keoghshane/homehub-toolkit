#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { inspectBackups } from './backup.js';
import { STANDARD_BUDGET_MODEL, analyzeBudgetCsv, parseMoneyToCents } from './budget-assistant.js';
import { analyzeActualBudgetDb } from './budget-intelligence.js';
import { DEFAULT_DB_PATH, RunLogDb } from './db.js';
import { DiagnosticsOverlapError, runDiagnostics } from './health.js';
import { detectImmichGo } from './immich-integration.js';
import { buildMealieStarterPack } from './mealie-starter.js';
import {
  PhotoMigrationOverlapError,
  migratePhotoLibrary,
  scanPhotoLibrary,
  type PhotoLayout,
} from './photo-migration.js';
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
    '  photo-scan      --source <path> [--no-hash] [--db <path>]',
    '  photo-migrate   --source <path> --dest <path> --operator-assisted [--layout preserve|by-year-month] [--db <path>]',
    '  immich-go-check',
    '  budget-model',
    '  budget-analyze  --csv <path> [--starting-balance <amount>] [--expected-ending <amount>] [--db <path>]',
    '  budget-intel    --actual-db <path> [--overlap-days <n>] [--dup-window-days <n>] [--db <path>]',
    '  mealie-pack',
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
        source: { type: 'string' },
        dest: { type: 'string' },
        layout: { type: 'string' },
        'no-hash': { type: 'boolean', default: false },
        'operator-assisted': { type: 'boolean', default: false },
        csv: { type: 'string' },
        'starting-balance': { type: 'string' },
        'expected-ending': { type: 'string' },
        'actual-db': { type: 'string' },
        'overlap-days': { type: 'string' },
        'dup-window-days': { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    });
  } catch {
    printUsage();
    return 2;
  }

  if (command === 'budget-model') {
    process.stdout.write(`${JSON.stringify(STANDARD_BUDGET_MODEL, null, 2)}\n`);
    return 0;
  }

  if (command === 'mealie-pack') {
    process.stdout.write(`${JSON.stringify(buildMealieStarterPack(), null, 2)}\n`);
    return 0;
  }

  if (command === 'immich-go-check') {
    const status = await detectImmichGo();
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
    return status.installed ? 0 : 1;
  }

  const dbPath = parsed.values.db ?? process.env.TOOLKIT_DB_PATH ?? DEFAULT_DB_PATH;
  const profile: Profile = parsed.values.vm ? 'vm' : 'hardware';

  const db = new RunLogDb(dbPath);
  try {
    if (command === 'budget-intel') {
      const actualDbPath = parsed.values['actual-db']?.trim();
      if (!actualDbPath) {
        process.stderr.write('Error: --actual-db <path> is required\n');
        printUsage();
        return 2;
      }
      const overlapDays = parsePositiveNumber(parsed.values['overlap-days'], '--overlap-days');
      const duplicateWindowDays = parsed.values['dup-window-days'] !== undefined
        ? Number(parsed.values['dup-window-days'])
        : undefined;
      const result = analyzeActualBudgetDb({
        actualDbPath,
        overlapDays,
        duplicateWindowDays,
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
      process.stdout.write(`${JSON.stringify({ runId: recorded.id, ...result }, null, 2)}\n`);
      return result.status === 'fail' ? 1 : 0;
    }
    if (command === 'photo-scan') {
      const sourceDir = parsed.values.source?.trim();
      if (!sourceDir) {
        process.stderr.write('Error: --source <path> is required\n');
        printUsage();
        return 2;
      }
      const result = await scanPhotoLibrary({
        sourceDir,
        computeHashes: !parsed.values['no-hash'],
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
      process.stdout.write(`${JSON.stringify({ runId: recorded.id, ...result }, null, 2)}\n`);
      return result.status === 'fail' ? 1 : 0;
    }

    if (command === 'photo-migrate') {
      if (!parsed.values['operator-assisted']) {
        process.stderr.write(
          'Error: photo-migrate is a mutating operator workflow and requires explicit --operator-assisted flag\n',
        );
        return 2;
      }
      const sourceDir = parsed.values.source?.trim();
      const destDir = parsed.values.dest?.trim();
      if (!sourceDir || !destDir) {
        process.stderr.write('Error: --source <path> and --dest <path> are required\n');
        printUsage();
        return 2;
      }
      const rawLayout = parsed.values.layout?.trim();
      const layout: PhotoLayout = rawLayout === 'by-year-month' ? 'by-year-month' : 'preserve';
      const result = await migratePhotoLibrary({ sourceDir, destDir, layout });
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
      process.stdout.write(`${JSON.stringify({ runId: recorded.id, ...result }, null, 2)}\n`);
      return result.status === 'fail' ? 1 : 0;
    }

    if (command === 'budget-analyze') {
      const csvPath = parsed.values.csv?.trim();
      if (!csvPath) {
        process.stderr.write('Error: --csv <path> is required\n');
        printUsage();
        return 2;
      }
      const startingBalanceCents =
        parsed.values['starting-balance'] !== undefined
          ? parseMoneyToCents(parsed.values['starting-balance'])
          : null;
      const expectedEndingBalanceCents =
        parsed.values['expected-ending'] !== undefined
          ? parseMoneyToCents(parsed.values['expected-ending'])
          : null;
      const result = await analyzeBudgetCsv({
        csvPath,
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
      process.stdout.write(`${JSON.stringify({ runId: recorded.id, ...result }, null, 2)}\n`);
      return result.status === 'fail' ? 1 : 0;
    }

    const templateDir = parsed.values.template;
    if (!templateDir || templateDir.trim().length === 0) {
      process.stderr.write('Error: --template <path> is required\n');
      printUsage();
      return 2;
    }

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
    if (
      err instanceof DiagnosticsOverlapError ||
      err instanceof RestoreDrillOverlapError ||
      err instanceof PhotoMigrationOverlapError
    ) {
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
