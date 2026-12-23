import { readFile } from 'node:fs/promises';
import type { NormalizedCheck } from './types.js';

export type EnvTier = 'required' | 'optional' | 'feature-dependent' | 'derived';

export interface DerivedRule {
  baseKey: 'HUB_DOMAIN';
  expectedProtocol: 'https:';
  expectedPort: number;
}

export interface FeatureDependency {
  toggleKey: string;
  featureName: string;
}

export interface EnvVarSpec {
  key: string;
  tier: EnvTier;
  secret?: boolean;
  defaultValue?: string;
  feature?: FeatureDependency;
  derived?: DerivedRule;
}

/**
 * 4-tier environment schema for client-hub-template v1.2.0 (a9c1ba7) — 47 keys (41 audited v1.1.x + 6 Homebox v1.2.0).
 */
export const DEFAULT_ENV_SCHEMA: readonly EnvVarSpec[] = [
  // Tier 1: Required (Compose :? secrets + HUB_DOMAIN required for live tailscale-serve.sh & derived URLs)
  { key: 'HUB_DOMAIN', tier: 'required', secret: false },
  { key: 'IMMICH_DB_PASSWORD', tier: 'required', secret: true },
  { key: 'PAPERLESS_DB_PASSWORD', tier: 'required', secret: true },
  { key: 'PAPERLESS_SECRET_KEY', tier: 'required', secret: true },
  { key: 'HBOX_AUTH_API_KEY_PEPPER', tier: 'required', secret: true },

  // Tier 2: Optional (Compose :- defaulted + general script-only defaults)
  { key: 'HUB_PROJECT_NAME', tier: 'optional', secret: false },
  { key: 'TZ', tier: 'optional', secret: false },
  { key: 'HUB_DATA_DIR', tier: 'optional', secret: false, defaultValue: '/srv/hub/data' },
  { key: 'PUID', tier: 'optional', secret: false },
  { key: 'PGID', tier: 'optional', secret: false },
  { key: 'BIND_ADDRESS', tier: 'optional', secret: false },
  { key: 'IMMICH_PORT', tier: 'optional', secret: false },
  { key: 'PAPERLESS_PORT', tier: 'optional', secret: false },
  { key: 'ACTUAL_PORT', tier: 'optional', secret: false },
  { key: 'MEALIE_PORT', tier: 'optional', secret: false },
  { key: 'HOMEBOX_PORT', tier: 'optional', secret: false, defaultValue: '7745' },
  { key: 'BACKREST_PORT', tier: 'optional', secret: false },
  { key: 'IMMICH_DB_USERNAME', tier: 'optional', secret: false },
  { key: 'IMMICH_DB_DATABASE_NAME', tier: 'optional', secret: false },
  { key: 'PAPERLESS_DB_NAME', tier: 'optional', secret: false },
  { key: 'PAPERLESS_DB_USER', tier: 'optional', secret: false },
  { key: 'PAPERLESS_OCR_LANGUAGE', tier: 'optional', secret: false },
  { key: 'PAPERLESS_ADMIN_USER', tier: 'optional', secret: false },
  { key: 'PAPERLESS_ADMIN_MAIL', tier: 'optional', secret: false },
  { key: 'PAPERLESS_ADMIN_PASSWORD', tier: 'optional', secret: true },
  { key: 'ACTUAL_UPLOAD_FILE_SYNC_SIZE_LIMIT_MB', tier: 'optional', secret: false },
  { key: 'ACTUAL_UPLOAD_SYNC_ENCRYPTED_FILE_SYNC_SIZE_LIMIT_MB', tier: 'optional', secret: false },
  { key: 'ACTUAL_UPLOAD_FILE_SIZE_LIMIT_MB', tier: 'optional', secret: false },
  { key: 'MEALIE_ALLOW_SIGNUP', tier: 'optional', secret: false },
  { key: 'HBOX_OPTIONS_ALLOW_REGISTRATION', tier: 'optional', secret: false },
  { key: 'HBOX_WEB_MAX_UPLOAD_SIZE', tier: 'optional', secret: false },
  { key: 'HBOX_LOG_LEVEL', tier: 'optional', secret: false },
  { key: 'HBOX_LOG_FORMAT', tier: 'optional', secret: false },
  { key: 'BACKREST_HOSTNAME', tier: 'optional', secret: false },
  { key: 'BACKREST_LOCAL_REPOS_DIR', tier: 'optional', secret: false },
  { key: 'HOUSEHOLD_NAME', tier: 'optional', secret: false },
  { key: 'DISK_USAGE_THRESHOLD', tier: 'optional', secret: false },

  // Tier 3: Feature-dependent (optional integration settings)
  { key: 'GEMINI_API_KEY', tier: 'feature-dependent', secret: true },
  { key: 'MEALIE_OPENAI_BASE_URL', tier: 'feature-dependent', secret: false },
  { key: 'MEALIE_OPENAI_MODEL', tier: 'feature-dependent', secret: false },
  { key: 'MEALIE_OPENAI_ENABLE_IMAGE_SERVICES', tier: 'feature-dependent', secret: false },
  { key: 'HEALTHCHECK_URL', tier: 'feature-dependent', secret: false },
  { key: 'SMART_DEVICE', tier: 'feature-dependent', secret: false },
  { key: 'HUB_GIT_REMOTE', tier: 'feature-dependent', secret: false },
  { key: 'HUB_GIT_BRANCH', tier: 'feature-dependent', secret: false },

  // Tier 4: Derived (Compose :? required + derived from HUB_DOMAIN)
  {
    key: 'PAPERLESS_URL',
    tier: 'derived',
    secret: false,
    derived: { baseKey: 'HUB_DOMAIN', expectedProtocol: 'https:', expectedPort: 8443 },
  },
  {
    key: 'MEALIE_BASE_URL',
    tier: 'derived',
    secret: false,
    derived: { baseKey: 'HUB_DOMAIN', expectedProtocol: 'https:', expectedPort: 9443 },
  },
];

export interface ParsedEnvAssignment {
  key: string;
  value: string;
  line: number;
  quoted: 'single' | 'double' | 'none';
}

export interface EnvSyntaxError {
  line: number;
  errorCode: 'ENV_MISSING_EQUALS' | 'ENV_INVALID_KEY' | 'ENV_UNCLOSED_QUOTE' | 'ENV_TRAILING_CHARACTERS';
}

export interface DuplicateKeyFinding {
  key: string;
  lines: number[];
}

/**
 * Internal parse representation.
 * IMPORTANT: Never serialize ParsedEnv directly to stdout, HTTP responses, or SQLite.
 */
export interface ParsedEnv {
  entries: ParsedEnvAssignment[];
  values: Map<string, ParsedEnvAssignment>;
  occurrences: Map<string, ParsedEnvAssignment[]>;
  duplicateKeys: DuplicateKeyFinding[];
  syntaxErrors: EnvSyntaxError[];
}

export interface PlaceholderFinding {
  key: string;
  line: number;
  tier: EnvTier | 'unclassified';
}

export interface FeatureMissingFinding {
  key: string;
  feature: string;
  toggleKey: string;
}

export interface DerivedErrorFinding {
  key: string;
  line: number | null;
  expectedPort: number;
  errorCode:
    | 'DERIVED_URL_MISSING'
    | 'DERIVED_BASE_MISSING'
    | 'DERIVED_URL_INVALID'
    | 'DERIVED_PROTOCOL_MISMATCH'
    | 'DERIVED_DOMAIN_MISMATCH'
    | 'DERIVED_PORT_MISMATCH';
}

/**
 * Safe validation report containing metadata, key names, line numbers, and error codes ONLY.
 * Zero variable values are ever included.
 */
export interface EnvValidationReport {
  valid: boolean;
  syntaxErrors: EnvSyntaxError[];
  duplicateKeys: DuplicateKeyFinding[];
  placeholders: PlaceholderFinding[];
  missingRequired: string[];
  missingFeatureDependent: FeatureMissingFinding[];
  derivedErrors: DerivedErrorFinding[];
  presentKeysByTier: Record<EnvTier | 'unclassified', string[]>;
  checks: NormalizedCheck[];
}

const KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLACEHOLDER_MARKER = 'CHANGE_ME_';

function isTruthyToggle(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on';
}

function parseDoubleQuotedValue(
  raw: string,
  line: number,
): { ok: true; value: string } | { ok: false; error: EnvSyntaxError } {
  let result = '';
  let i = 1; // skip opening "
  let closed = false;

  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!;
      switch (next) {
        case 'n':
          result += '\n';
          break;
        case 'r':
          result += '\r';
          break;
        case 't':
          result += '\t';
          break;
        case '"':
          result += '"';
          break;
        case '\\':
          result += '\\';
          break;
        default:
          result += next;
          break;
      }
      i += 2;
      continue;
    }
    if (ch === '"') {
      closed = true;
      i += 1;
      break;
    }
    result += ch;
    i += 1;
  }

  if (!closed) {
    return { ok: false, error: { line, errorCode: 'ENV_UNCLOSED_QUOTE' } };
  }

  const trailing = raw.slice(i).trim();
  if (trailing.length > 0 && !trailing.startsWith('#')) {
    return { ok: false, error: { line, errorCode: 'ENV_TRAILING_CHARACTERS' } };
  }

  return { ok: true, value: result };
}

function parseSingleQuotedValue(
  raw: string,
  line: number,
): { ok: true; value: string } | { ok: false; error: EnvSyntaxError } {
  const closeIdx = raw.indexOf("'", 1);
  if (closeIdx === -1) {
    return { ok: false, error: { line, errorCode: 'ENV_UNCLOSED_QUOTE' } };
  }

  const value = raw.slice(1, closeIdx);
  const trailing = raw.slice(closeIdx + 1).trim();
  if (trailing.length > 0 && !trailing.startsWith('#')) {
    return { ok: false, error: { line, errorCode: 'ENV_TRAILING_CHARACTERS' } };
  }

  return { ok: true, value };
}

function parseUnquotedValue(raw: string): string {
  // Only treat '#' as an inline comment when preceded by whitespace.
  // Values containing '#' directly (e.g. abc#123) or '=' (e.g. a=b=c) are preserved intact.
  let endIndex = raw.length;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '#' && i > 0 && /\s/.test(raw[i - 1]!)) {
      endIndex = i;
      break;
    }
  }
  return raw.slice(0, endIndex).trim();
}

/**
 * Safely parses `.env` content without executing shell expansion.
 * Handles full-line comments, inline comments, single/double quotes, values containing `#` or `=`, and duplicate keys.
 */
export function parseEnvContent(content: string): ParsedEnv {
  const lines = content.split(/\r?\n/);
  const entries: ParsedEnvAssignment[] = [];
  const values = new Map<string, ParsedEnvAssignment>();
  const occurrences = new Map<string, ParsedEnvAssignment[]>();
  const syntaxErrors: EnvSyntaxError[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1;
    const rawLine = lines[idx] ?? '';
    const trimmed = rawLine.trim();

    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }

    const withoutExport = trimmed.startsWith('export ') && trimmed.length > 7
      ? trimmed.slice(7).trimStart()
      : trimmed;

    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex === -1) {
      syntaxErrors.push({ line: lineNum, errorCode: 'ENV_MISSING_EQUALS' });
      continue;
    }

    const key = withoutExport.slice(0, eqIndex).trim();
    if (!KEY_REGEX.test(key)) {
      syntaxErrors.push({ line: lineNum, errorCode: 'ENV_INVALID_KEY' });
      continue;
    }

    const rawValuePart = withoutExport.slice(eqIndex + 1).trimStart();
    let value: string;
    let quoted: 'single' | 'double' | 'none' = 'none';

    if (rawValuePart.startsWith('"')) {
      quoted = 'double';
      const parsed = parseDoubleQuotedValue(rawValuePart, lineNum);
      if (!parsed.ok) {
        syntaxErrors.push(parsed.error);
        continue;
      }
      value = parsed.value;
    } else if (rawValuePart.startsWith("'")) {
      quoted = 'single';
      const parsed = parseSingleQuotedValue(rawValuePart, lineNum);
      if (!parsed.ok) {
        syntaxErrors.push(parsed.error);
        continue;
      }
      value = parsed.value;
    } else {
      value = parseUnquotedValue(rawValuePart);
    }

    const assignment: ParsedEnvAssignment = {
      key,
      value,
      line: lineNum,
      quoted,
    };

    entries.push(assignment);
    values.set(key, assignment);

    const existing = occurrences.get(key);
    if (existing) {
      existing.push(assignment);
    } else {
      occurrences.set(key, [assignment]);
    }
  }

  const duplicateKeys: DuplicateKeyFinding[] = [];
  for (const [key, list] of occurrences.entries()) {
    if (list.length > 1) {
      duplicateKeys.push({
        key,
        lines: list.map((item) => item.line),
      });
    }
  }

  return {
    entries,
    values,
    occurrences,
    duplicateKeys,
    syntaxErrors,
  };
}

export async function parseEnvFile(filePath: string): Promise<ParsedEnv> {
  const content = await readFile(filePath, 'utf8');
  return parseEnvContent(content);
}

export function classifyEnvKey(
  key: string,
  schema: readonly EnvVarSpec[] = DEFAULT_ENV_SCHEMA,
): EnvTier | 'unclassified' {
  const spec = schema.find((item) => item.key === key);
  return spec ? spec.tier : 'unclassified';
}

function isValidDomainHostname(domain: string): boolean {
  const trimmed = domain.trim();
  if (trimmed.length === 0 || trimmed.includes('://') || /[\s/:]/.test(trimmed)) {
    return false;
  }
  try {
    const probe = new URL(`https://${trimmed}`);
    return probe.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Validates parsed `.env` against the 4-tier schema and emits only secret-free findings and normalized checks.
 */
export function validateEnv(
  parsed: ParsedEnv,
  schema: readonly EnvVarSpec[] = DEFAULT_ENV_SCHEMA,
): EnvValidationReport {
  const startMs = Date.now();
  const schemaMap = new Map<string, EnvVarSpec>();
  for (const spec of schema) {
    schemaMap.set(spec.key, spec);
  }

  const presentKeysByTier: Record<EnvTier | 'unclassified', string[]> = {
    required: [],
    optional: [],
    'feature-dependent': [],
    derived: [],
    unclassified: [],
  };

  for (const key of parsed.values.keys()) {
    const tier = schemaMap.get(key)?.tier ?? 'unclassified';
    presentKeysByTier[tier].push(key);
  }

  const checks: NormalizedCheck[] = [];

  // 1. Syntax check
  if (parsed.syntaxErrors.length > 0) {
    for (const err of parsed.syntaxErrors) {
      checks.push({
        check: `env.syntax.L${err.line}`,
        status: 'fail',
        durationMs: 0,
        errorCode: err.errorCode,
      });
    }
  } else {
    checks.push({
      check: 'env.syntax',
      status: 'pass',
      durationMs: 0,
      errorCode: null,
    });
  }

  // 2. Duplicate key check
  if (parsed.duplicateKeys.length > 0) {
    for (const dup of parsed.duplicateKeys) {
      checks.push({
        check: `env.duplicate.${dup.key}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'ENV_DUPLICATE_KEY',
      });
    }
  } else {
    checks.push({
      check: 'env.duplicates',
      status: 'pass',
      durationMs: 0,
      errorCode: null,
    });
  }

  // 3. Placeholder detection (key name & line number only — NEVER values)
  const placeholders: PlaceholderFinding[] = [];
  for (const entry of parsed.entries) {
    if (entry.value.includes(PLACEHOLDER_MARKER)) {
      const tier = schemaMap.get(entry.key)?.tier ?? 'unclassified';
      placeholders.push({
        key: entry.key,
        line: entry.line,
        tier,
      });
      checks.push({
        check: `env.placeholder.${entry.key}:L${entry.line}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'ENV_PLACEHOLDER_DETECTED',
      });
    }
  }
  if (placeholders.length === 0) {
    checks.push({
      check: 'env.placeholders',
      status: 'pass',
      durationMs: 0,
      errorCode: null,
    });
  }

  // 4. Required tier
  const missingRequired: string[] = [];
  for (const spec of schema) {
    if (spec.tier !== 'required') {
      continue;
    }
    const assigned = parsed.values.get(spec.key);
    if (!assigned || assigned.value.trim().length === 0) {
      missingRequired.push(spec.key);
      checks.push({
        check: `env.required.${spec.key}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'ENV_REQUIRED_MISSING',
      });
    }
  }
  if (missingRequired.length === 0) {
    checks.push({
      check: 'env.required',
      status: 'pass',
      durationMs: 0,
      errorCode: null,
    });
  }

  // 5. Optional tier (informational pass — never fails when absent)
  checks.push({
    check: 'env.optional',
    status: 'pass',
    durationMs: 0,
    errorCode: null,
  });

  // 6. Feature-dependent tier
  const missingFeatureDependent: FeatureMissingFinding[] = [];
  let anyFeatureEnabled = false;
  for (const spec of schema) {
    if (spec.tier !== 'feature-dependent' || !spec.feature) {
      continue;
    }
    const toggleVal = parsed.values.get(spec.feature.toggleKey)?.value;
    if (!isTruthyToggle(toggleVal)) {
      continue;
    }
    anyFeatureEnabled = true;
    const assigned = parsed.values.get(spec.key);
    if (!assigned || assigned.value.trim().length === 0) {
      missingFeatureDependent.push({
        key: spec.key,
        feature: spec.feature.featureName,
        toggleKey: spec.feature.toggleKey,
      });
      checks.push({
        check: `env.feature.${spec.feature.featureName}.${spec.key}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'ENV_FEATURE_VAR_MISSING',
      });
    }
  }
  if (missingFeatureDependent.length === 0) {
    checks.push({
      check: 'env.feature_dependent',
      status: anyFeatureEnabled ? 'pass' : 'skip',
      durationMs: 0,
      errorCode: null,
    });
  }

  // 7. Derived tier (HUB_DOMAIN -> PAPERLESS_URL :8443, MEALIE_BASE_URL :9443)
  const derivedErrors: DerivedErrorFinding[] = [];
  for (const spec of schema) {
    if (spec.tier !== 'derived' || !spec.derived) {
      continue;
    }
    const assigned = parsed.values.get(spec.key);
    const baseAssigned = parsed.values.get(spec.derived.baseKey);

    if (!assigned || assigned.value.trim().length === 0) {
      derivedErrors.push({
        key: spec.key,
        line: assigned?.line ?? null,
        expectedPort: spec.derived.expectedPort,
        errorCode: 'DERIVED_URL_MISSING',
      });
      checks.push({
        check: `env.derived.${spec.key}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'DERIVED_URL_MISSING',
      });
      continue;
    }

    if (
      !baseAssigned ||
      baseAssigned.value.trim().length === 0 ||
      baseAssigned.value.includes(PLACEHOLDER_MARKER) ||
      !isValidDomainHostname(baseAssigned.value)
    ) {
      derivedErrors.push({
        key: spec.key,
        line: assigned.line,
        expectedPort: spec.derived.expectedPort,
        errorCode: 'DERIVED_BASE_MISSING',
      });
      checks.push({
        check: `env.derived.${spec.key}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'DERIVED_BASE_MISSING',
      });
      continue;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(assigned.value.trim());
    } catch {
      derivedErrors.push({
        key: spec.key,
        line: assigned.line,
        expectedPort: spec.derived.expectedPort,
        errorCode: 'DERIVED_URL_INVALID',
      });
      checks.push({
        check: `env.derived.${spec.key}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'DERIVED_URL_INVALID',
      });
      continue;
    }

    const expectedDomain = baseAssigned.value.trim().toLowerCase();
    const expectedPortStr = String(spec.derived.expectedPort);

    if (parsedUrl.protocol !== spec.derived.expectedProtocol) {
      derivedErrors.push({
        key: spec.key,
        line: assigned.line,
        expectedPort: spec.derived.expectedPort,
        errorCode: 'DERIVED_PROTOCOL_MISMATCH',
      });
      checks.push({
        check: `env.derived.${spec.key}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'DERIVED_PROTOCOL_MISMATCH',
      });
      continue;
    }

    if (parsedUrl.hostname.toLowerCase() !== expectedDomain) {
      derivedErrors.push({
        key: spec.key,
        line: assigned.line,
        expectedPort: spec.derived.expectedPort,
        errorCode: 'DERIVED_DOMAIN_MISMATCH',
      });
      checks.push({
        check: `env.derived.${spec.key}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'DERIVED_DOMAIN_MISMATCH',
      });
      continue;
    }

    if (parsedUrl.port !== expectedPortStr) {
      derivedErrors.push({
        key: spec.key,
        line: assigned.line,
        expectedPort: spec.derived.expectedPort,
        errorCode: 'DERIVED_PORT_MISMATCH',
      });
      checks.push({
        check: `env.derived.${spec.key}`,
        status: 'fail',
        durationMs: 0,
        errorCode: 'DERIVED_PORT_MISMATCH',
      });
      continue;
    }

    checks.push({
      check: `env.derived.${spec.key}`,
      status: 'pass',
      durationMs: 0,
      errorCode: null,
    });
  }

  const totalDuration = Math.max(0, Date.now() - startMs);
  if (checks.length > 0 && checks[0]) {
    checks[0] = { ...checks[0], durationMs: totalDuration };
  }

  const valid =
    parsed.syntaxErrors.length === 0 &&
    parsed.duplicateKeys.length === 0 &&
    placeholders.length === 0 &&
    missingRequired.length === 0 &&
    missingFeatureDependent.length === 0 &&
    derivedErrors.length === 0;

  return {
    valid,
    syntaxErrors: [...parsed.syntaxErrors],
    duplicateKeys: parsed.duplicateKeys.map((d) => ({ key: d.key, lines: [...d.lines] })),
    placeholders,
    missingRequired,
    missingFeatureDependent,
    derivedErrors,
    presentKeysByTier,
    checks,
  };
}
