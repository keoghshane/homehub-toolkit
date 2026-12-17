import { access, constants, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_ENV_SCHEMA,
  parseEnvFile,
  validateEnv,
  type EnvValidationReport,
  type EnvVarSpec,
  type ParsedEnv,
} from './env.js';
import { readTemplateGitInfo } from './git.js';
import {
  aggregateRunStatus,
  normalizeCheck,
  type NormalizedCheck,
  type Profile,
  type RunStatus,
} from './types.js';

export interface PreflightOptions {
  templateDir: string;
  dataDir?: string;
  profile?: Profile;
  envFile?: string;
  schema?: readonly EnvVarSpec[];
}

export interface PreflightEnvSummary {
  valid: boolean;
  syntaxErrors: EnvValidationReport['syntaxErrors'];
  duplicateKeys: EnvValidationReport['duplicateKeys'];
  placeholders: EnvValidationReport['placeholders'];
  missingRequired: EnvValidationReport['missingRequired'];
  missingFeatureDependent: EnvValidationReport['missingFeatureDependent'];
  derivedErrors: EnvValidationReport['derivedErrors'];
  presentKeysByTier: EnvValidationReport['presentKeysByTier'];
}

export interface PreflightResult {
  kind: 'preflight';
  profile: Profile;
  templateVersion: string;
  templateCommit: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: NormalizedCheck[];
  envSummary: PreflightEnvSummary | null;
}

const DEFAULT_HUB_DATA_DIR = '/srv/hub/data';

export async function checkDbDumpsDir(
  baseDataDir: string,
  fsDeps: {
    statFn?: typeof stat;
    accessFn?: typeof access;
  } = {},
): Promise<NormalizedCheck> {
  const startMs = Date.now();
  const dbDumpsPath = path.join(baseDataDir, 'db-dumps');
  const statFn = fsDeps.statFn ?? stat;
  const accessFn = fsDeps.accessFn ?? access;

  let stats;
  try {
    stats = await statFn(dbDumpsPath);
  } catch {
    return normalizeCheck({
      check: 'storage.db_dumps',
      status: 'fail',
      durationMs: Date.now() - startMs,
      errorCode: 'DB_DUMPS_DIR_MISSING',
    });
  }

  if (!stats.isDirectory()) {
    return normalizeCheck({
      check: 'storage.db_dumps',
      status: 'fail',
      durationMs: Date.now() - startMs,
      errorCode: 'DB_DUMPS_NOT_DIRECTORY',
    });
  }

  if (stats.uid === 0) {
    return normalizeCheck({
      check: 'storage.db_dumps',
      status: 'fail',
      durationMs: Date.now() - startMs,
      errorCode: 'DB_DUMPS_ROOT_OWNED',
    });
  }

  const ownerWritableBit = (stats.mode & 0o200) !== 0;
  if (!ownerWritableBit) {
    return normalizeCheck({
      check: 'storage.db_dumps',
      status: 'fail',
      durationMs: Date.now() - startMs,
      errorCode: 'DB_DUMPS_NOT_WRITABLE',
    });
  }

  try {
    await accessFn(dbDumpsPath, constants.W_OK);
  } catch {
    return normalizeCheck({
      check: 'storage.db_dumps',
      status: 'fail',
      durationMs: Date.now() - startMs,
      errorCode: 'DB_DUMPS_NOT_WRITABLE',
    });
  }

  return normalizeCheck({
    check: 'storage.db_dumps',
    status: 'pass',
    durationMs: Date.now() - startMs,
    errorCode: null,
  });
}

async function checkComposeVm(templateDir: string, profile: Profile): Promise<NormalizedCheck> {
  if (profile !== 'vm') {
    return normalizeCheck({
      check: 'profile.compose_vm',
      status: 'skip',
      durationMs: 0,
      errorCode: null,
    });
  }

  const startMs = Date.now();
  const composeVmPath = path.join(templateDir, 'compose.vm.yaml');
  try {
    const stats = await stat(composeVmPath);
    if (!stats.isFile()) {
      return normalizeCheck({
        check: 'profile.compose_vm',
        status: 'fail',
        durationMs: Date.now() - startMs,
        errorCode: 'COMPOSE_VM_NOT_FILE',
      });
    }
    return normalizeCheck({
      check: 'profile.compose_vm',
      status: 'pass',
      durationMs: Date.now() - startMs,
      errorCode: null,
    });
  } catch {
    return normalizeCheck({
      check: 'profile.compose_vm',
      status: 'fail',
      durationMs: Date.now() - startMs,
      errorCode: 'COMPOSE_VM_MISSING',
    });
  }
}

export async function runPreflight(options: PreflightOptions): Promise<PreflightResult> {
  const startedAtDate = new Date();
  const startMs = startedAtDate.getTime();
  const profile: Profile = options.profile ?? 'hardware';
  const resolvedTemplateDir = path.resolve(options.templateDir);
  const checks: NormalizedCheck[] = [];

  // 1. Validate template path
  let templateExists = false;
  const templateCheckStart = Date.now();
  try {
    const stats = await stat(resolvedTemplateDir);
    if (stats.isDirectory()) {
      templateExists = true;
      checks.push(
        normalizeCheck({
          check: 'template.path',
          status: 'pass',
          durationMs: Date.now() - templateCheckStart,
          errorCode: null,
        }),
      );
    } else {
      checks.push(
        normalizeCheck({
          check: 'template.path',
          status: 'fail',
          durationMs: Date.now() - templateCheckStart,
          errorCode: 'TEMPLATE_NOT_DIRECTORY',
        }),
      );
    }
  } catch {
    checks.push(
      normalizeCheck({
        check: 'template.path',
        status: 'fail',
        durationMs: Date.now() - templateCheckStart,
        errorCode: 'TEMPLATE_PATH_MISSING',
      }),
    );
  }

  if (!templateExists) {
    const finishedAtDate = new Date();
    return {
      kind: 'preflight',
      profile,
      templateVersion: 'unknown',
      templateCommit: 'unknown',
      status: aggregateRunStatus(checks),
      startedAt: startedAtDate.toISOString(),
      finishedAt: finishedAtDate.toISOString(),
      durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
      checks,
      envSummary: null,
    };
  }

  // 2. Read template git tag/commit (strictly read-only)
  const gitStart = Date.now();
  const gitInfo = await readTemplateGitInfo(resolvedTemplateDir);
  checks.push(
    normalizeCheck({
      check: 'template.git',
      status: gitInfo.isGitRepo ? 'pass' : 'fail',
      durationMs: Date.now() - gitStart,
      errorCode: gitInfo.isGitRepo ? null : 'TEMPLATE_NOT_GIT_REPO',
    }),
  );

  if (gitInfo.isGitRepo) {
    checks.push(
      normalizeCheck({
        check: 'template.compatibility',
        status: gitInfo.isCompatibleTag ? 'pass' : 'warn',
        durationMs: 0,
        errorCode: gitInfo.isCompatibleTag ? null : 'TEMPLATE_VERSION_MISMATCH',
      }),
    );
  } else {
    checks.push(
      normalizeCheck({
        check: 'template.compatibility',
        status: 'skip',
        durationMs: 0,
        errorCode: null,
      }),
    );
  }

  // 3. Parse and validate .env against 4-tier schema (never expose values)
  const envPath = options.envFile ? path.resolve(options.envFile) : path.join(resolvedTemplateDir, '.env');
  const envStart = Date.now();
  let parsedEnv: ParsedEnv | null = null;
  let envSummary: PreflightEnvSummary | null = null;

  try {
    const envStats = await stat(envPath);
    if (!envStats.isFile()) {
      checks.push(
        normalizeCheck({
          check: 'env.file',
          status: 'fail',
          durationMs: Date.now() - envStart,
          errorCode: 'ENV_NOT_A_FILE',
        }),
      );
    } else {
      parsedEnv = await parseEnvFile(envPath);
      checks.push(
        normalizeCheck({
          check: 'env.file',
          status: 'pass',
          durationMs: Date.now() - envStart,
          errorCode: null,
        }),
      );

      const report = validateEnv(parsedEnv, options.schema ?? DEFAULT_ENV_SCHEMA);
      for (const check of report.checks) {
        checks.push(normalizeCheck(check));
      }

      envSummary = {
        valid: report.valid,
        syntaxErrors: report.syntaxErrors,
        duplicateKeys: report.duplicateKeys,
        placeholders: report.placeholders,
        missingRequired: report.missingRequired,
        missingFeatureDependent: report.missingFeatureDependent,
        derivedErrors: report.derivedErrors,
        presentKeysByTier: report.presentKeysByTier,
      };
    }
  } catch {
    checks.push(
      normalizeCheck({
        check: 'env.file',
        status: 'fail',
        durationMs: Date.now() - envStart,
        errorCode: 'ENV_FILE_MISSING',
      }),
    );
  }

  // 4. Check ${HUB_DATA_DIR:-/srv/hub/data}/db-dumps (or explicit dataDir override)
  const envDataDir = parsedEnv?.values.get('HUB_DATA_DIR')?.value.trim();
  const effectiveDataDir =
    options.dataDir && options.dataDir.trim().length > 0
      ? path.resolve(options.dataDir)
      : envDataDir && envDataDir.length > 0
        ? path.resolve(envDataDir)
        : DEFAULT_HUB_DATA_DIR;

  checks.push(await checkDbDumpsDir(effectiveDataDir));

  // 5. Profile-specific compose.vm.yaml check
  checks.push(await checkComposeVm(resolvedTemplateDir, profile));

  const finishedAtDate = new Date();
  return {
    kind: 'preflight',
    profile,
    templateVersion: gitInfo.templateVersion,
    templateCommit: gitInfo.templateCommit,
    status: aggregateRunStatus(checks),
    startedAt: startedAtDate.toISOString(),
    finishedAt: finishedAtDate.toISOString(),
    durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
    checks,
    envSummary,
  };
}
