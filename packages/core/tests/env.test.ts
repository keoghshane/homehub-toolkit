import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyEnvKey, DEFAULT_ENV_SCHEMA, parseEnvContent, validateEnv, type EnvVarSpec } from '../src/env.js';
import { buildValidSyntheticEnv, SYNTHETIC_SECRET_SENTINELS } from './helpers.js';

describe('env.ts parser and 4-tier validator', () => {
  it('ignores commented-out placeholders and comments', () => {
    const content = [
      '# Full line comment',
      '   # IMMICH_DB_PASSWORD=CHANGE_ME_COMMENTED_OUT',
      '# PAPERLESS_SECRET_KEY=CHANGE_ME_ALSO_COMMENTED',
      buildValidSyntheticEnv(),
    ].join('\n');

    const parsed = parseEnvContent(content);
    const report = validateEnv(parsed);

    assert.equal(report.valid, true);
    assert.equal(report.placeholders.length, 0);
  });

  it('detects active CHANGE_ME_ placeholders by key name and line number only without exposing values', () => {
    const sentinel = SYNTHETIC_SECRET_SENTINELS[5];
    const content = [
      'HUB_DOMAIN=hub.synthetic.example',
      'TZ=UTC',
      `IMMICH_DB_PASSWORD=${sentinel}`,
      `PAPERLESS_DB_PASSWORD=${SYNTHETIC_SECRET_SENTINELS[1]}`,
      `PAPERLESS_SECRET_KEY=${SYNTHETIC_SECRET_SENTINELS[2]}`,
      `PAPERLESS_ADMIN_PASSWORD=${SYNTHETIC_SECRET_SENTINELS[3]}`,
      'PAPERLESS_URL=https://hub.synthetic.example:8443',
      'MEALIE_BASE_URL=https://hub.synthetic.example:9443',
    ].join('\n');

    const parsed = parseEnvContent(content);
    const report = validateEnv(parsed);

    assert.equal(report.valid, false);
    assert.deepEqual(report.placeholders, [
      { key: 'IMMICH_DB_PASSWORD', line: 3, tier: 'required' },
    ]);

    const serialized = JSON.stringify(report);
    for (const secret of SYNTHETIC_SECRET_SENTINELS) {
      assert.equal(serialized.includes(secret), false, `Secret sentinel leaked in report: ${secret}`);
    }
  });

  it('parses quoted values, escaped chars, and values containing # or =', () => {
    const content = [
      'DOUBLE_QUOTED="abc#def=ghi \\"quoted\\"" # trailing comment',
      "SINGLE_QUOTED='single#hash=equals' # trailing comment",
      'UNQUOTED_HASH_EQ=raw#value=with=equals # inline comment after space',
      'UNQUOTED_ONLY_EQ=foo=bar=baz',
      'export EXPORTED_KEY="ok=1#2"',
    ].join('\n');

    const parsed = parseEnvContent(content);
    assert.equal(parsed.syntaxErrors.length, 0);
    assert.equal(parsed.values.get('DOUBLE_QUOTED')?.value, 'abc#def=ghi "quoted"');
    assert.equal(parsed.values.get('SINGLE_QUOTED')?.value, 'single#hash=equals');
    assert.equal(parsed.values.get('UNQUOTED_HASH_EQ')?.value, 'raw#value=with=equals');
    assert.equal(parsed.values.get('UNQUOTED_ONLY_EQ')?.value, 'foo=bar=baz');
    assert.equal(parsed.values.get('EXPORTED_KEY')?.value, 'ok=1#2');
  });

  it('detects duplicate keys with exact line numbers and no exposed values', () => {
    const content = [
      buildValidSyntheticEnv(),
      'TZ=America/Los_Angeles',
      `IMMICH_DB_PASSWORD=${SYNTHETIC_SECRET_SENTINELS[0]}_DUP`,
    ].join('\n');

    const parsed = parseEnvContent(content);
    const report = validateEnv(parsed);

    assert.equal(report.valid, false);
    const dupKeys = report.duplicateKeys.map((d) => d.key).sort();
    assert.deepEqual(dupKeys, ['IMMICH_DB_PASSWORD', 'TZ']);
    assert.equal(report.duplicateKeys.find((d) => d.key === 'TZ')?.lines.length, 2);

    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes(SYNTHETIC_SECRET_SENTINELS[0]), false);
    assert.equal(serialized.includes('America/Los_Angeles'), false);
  });

  it('flags missing required variables', () => {
    const content = [
      'HUB_DOMAIN=hub.synthetic.example',
      'PAPERLESS_URL=https://hub.synthetic.example:8443',
      'MEALIE_BASE_URL=https://hub.synthetic.example:9443',
    ].join('\n');

    const report = validateEnv(parseEnvContent(content));
    assert.equal(report.valid, false);
    assert.deepEqual([...report.missingRequired].sort(), [
      'HBOX_AUTH_API_KEY_PEPPER',
      'IMMICH_DB_PASSWORD',
      'PAPERLESS_DB_PASSWORD',
      'PAPERLESS_SECRET_KEY',
    ]);
    assert.equal(report.missingRequired.includes('TZ'), false);
    assert.equal(report.missingRequired.includes('PAPERLESS_ADMIN_PASSWORD'), false);
    assert.equal(report.missingRequired.includes('MEALIE_DB_PASSWORD'), false);
  });

  it('handles optional integrations gracefully whether absent or present', () => {
    const withoutOptional = validateEnv(parseEnvContent(buildValidSyntheticEnv()));
    assert.equal(withoutOptional.valid, true);
    assert.equal(classifyEnvKey('PAPERLESS_ADMIN_PASSWORD'), 'optional');
    assert.equal(classifyEnvKey('HOUSEHOLD_NAME'), 'optional');
    assert.equal(classifyEnvKey('DISK_USAGE_THRESHOLD'), 'optional');
    assert.equal(classifyEnvKey('GEMINI_API_KEY'), 'feature-dependent');
    assert.equal(classifyEnvKey('HEALTHCHECK_URL'), 'feature-dependent');
    assert.equal(classifyEnvKey('MEALIE_DB_PASSWORD'), 'unclassified');

    const withOptional = validateEnv(
      parseEnvContent(
        buildValidSyntheticEnv({
          PAPERLESS_ADMIN_PASSWORD: SYNTHETIC_SECRET_SENTINELS[3],
          HOUSEHOLD_NAME: 'Synthetic Family',
          DISK_USAGE_THRESHOLD: '85',
          GEMINI_API_KEY: SYNTHETIC_SECRET_SENTINELS[4],
          HEALTHCHECK_URL: 'https://hc-ping.synthetic.example/uuid',
        }),
      ),
    );
    assert.equal(withOptional.valid, true);
    assert.ok(withOptional.presentKeysByTier.optional.includes('PAPERLESS_ADMIN_PASSWORD'));
    assert.ok(withOptional.presentKeysByTier.optional.includes('HOUSEHOLD_NAME'));
    assert.ok(withOptional.presentKeysByTier.optional.includes('DISK_USAGE_THRESHOLD'));
    assert.ok(withOptional.presentKeysByTier['feature-dependent'].includes('GEMINI_API_KEY'));
    assert.ok(withOptional.presentKeysByTier['feature-dependent'].includes('HEALTHCHECK_URL'));
  });

  it('enforces feature-dependent variables only when their toggle is enabled', () => {
    const customSchema: readonly EnvVarSpec[] = [
      ...DEFAULT_ENV_SCHEMA,
      { key: 'CUSTOM_FEATURE_ENABLED', tier: 'optional', secret: false },
      {
        key: 'CUSTOM_FEATURE_TOKEN',
        tier: 'feature-dependent',
        secret: true,
        feature: { toggleKey: 'CUSTOM_FEATURE_ENABLED', featureName: 'custom_feature' },
      },
    ];

    const disabled = validateEnv(
      parseEnvContent(buildValidSyntheticEnv({ CUSTOM_FEATURE_ENABLED: 'false' })),
      customSchema,
    );
    assert.equal(disabled.valid, true);
    assert.equal(disabled.missingFeatureDependent.length, 0);

    const enabledMissing = validateEnv(
      parseEnvContent(buildValidSyntheticEnv({ CUSTOM_FEATURE_ENABLED: 'true' })),
      customSchema,
    );
    assert.equal(enabledMissing.valid, false);
    assert.deepEqual(
      enabledMissing.missingFeatureDependent.map((m) => m.key),
      ['CUSTOM_FEATURE_TOKEN'],
    );

    const enabledComplete = validateEnv(
      parseEnvContent(
        buildValidSyntheticEnv({
          CUSTOM_FEATURE_ENABLED: 'true',
          CUSTOM_FEATURE_TOKEN: 'synthetic-feature-token',
        }),
      ),
      customSchema,
    );
    assert.equal(enabledComplete.valid, true);
    assert.equal(enabledComplete.missingFeatureDependent.length, 0);
  });

  it('validates derived domain, port (:8443/:9443), and protocol for PAPERLESS_URL and MEALIE_BASE_URL', () => {
    const wrongPort = validateEnv(
      parseEnvContent(
        buildValidSyntheticEnv({
          PAPERLESS_URL: 'https://hub.synthetic.example:8000',
          MEALIE_BASE_URL: 'https://hub.synthetic.example:9000',
        }),
      ),
    );
    assert.equal(wrongPort.valid, false);
    assert.deepEqual(
      wrongPort.derivedErrors.map((e) => ({ key: e.key, errorCode: e.errorCode, expectedPort: e.expectedPort })),
      [
        { key: 'PAPERLESS_URL', errorCode: 'DERIVED_PORT_MISMATCH', expectedPort: 8443 },
        { key: 'MEALIE_BASE_URL', errorCode: 'DERIVED_PORT_MISMATCH', expectedPort: 9443 },
      ],
    );

    const wrongDomain = validateEnv(
      parseEnvContent(
        buildValidSyntheticEnv({
          PAPERLESS_URL: 'https://other.synthetic.example:8443',
          MEALIE_BASE_URL: 'http://hub.synthetic.example:9443',
        }),
      ),
    );
    assert.equal(wrongDomain.valid, false);
    assert.equal(
      wrongDomain.derivedErrors.find((e) => e.key === 'PAPERLESS_URL')?.errorCode,
      'DERIVED_DOMAIN_MISMATCH',
    );
    assert.equal(
      wrongDomain.derivedErrors.find((e) => e.key === 'MEALIE_BASE_URL')?.errorCode,
      'DERIVED_PROTOCOL_MISMATCH',
    );
  });

  it('classifies all 47 client-hub-template v1.2.0 (a9c1ba7) keys with zero unclassified and passes minimal required set', () => {
    assert.equal(DEFAULT_ENV_SCHEMA.length, 47);
    const schemaKeys = new Set(DEFAULT_ENV_SCHEMA.map((s) => s.key));
    assert.equal(schemaKeys.size, 47);
    assert.equal(classifyEnvKey('HBOX_OPTIONS_ALLOW_ANALYTICS'), 'unclassified');

    const all47Env = [
      'HUB_DOMAIN=hub.synthetic.example',
      `IMMICH_DB_PASSWORD=${SYNTHETIC_SECRET_SENTINELS[0]}`,
      `PAPERLESS_DB_PASSWORD=${SYNTHETIC_SECRET_SENTINELS[1]}`,
      `PAPERLESS_SECRET_KEY=${SYNTHETIC_SECRET_SENTINELS[2]}`,
      'HBOX_AUTH_API_KEY_PEPPER=SYNTHETIC_HOMEBOX_PEPPER_112233',
      'PAPERLESS_URL=https://hub.synthetic.example:8443',
      'MEALIE_BASE_URL=https://hub.synthetic.example:9443',
      'HUB_PROJECT_NAME=homehub',
      'TZ=UTC',
      'HUB_DATA_DIR=/srv/hub/data',
      'PUID=1000',
      'PGID=1000',
      'BIND_ADDRESS=127.0.0.1',
      'IMMICH_PORT=2283',
      'PAPERLESS_PORT=8000',
      'ACTUAL_PORT=5006',
      'MEALIE_PORT=9925',
      'HOMEBOX_PORT=7745',
      'BACKREST_PORT=9898',
      'IMMICH_DB_USERNAME=postgres',
      'IMMICH_DB_DATABASE_NAME=immich',
      'PAPERLESS_DB_NAME=paperless',
      'PAPERLESS_DB_USER=paperless',
      'PAPERLESS_OCR_LANGUAGE=eng',
      'PAPERLESS_ADMIN_USER=admin',
      'PAPERLESS_ADMIN_MAIL=admin@synthetic.example',
      `PAPERLESS_ADMIN_PASSWORD=${SYNTHETIC_SECRET_SENTINELS[3]}`,
      'ACTUAL_UPLOAD_FILE_SYNC_SIZE_LIMIT_MB=20',
      'ACTUAL_UPLOAD_SYNC_ENCRYPTED_FILE_SYNC_SIZE_LIMIT_MB=50',
      'ACTUAL_UPLOAD_FILE_SIZE_LIMIT_MB=20',
      'MEALIE_ALLOW_SIGNUP=false',
      'HBOX_OPTIONS_ALLOW_REGISTRATION=false',
      'HBOX_WEB_MAX_UPLOAD_SIZE=10',
      'HBOX_LOG_LEVEL=info',
      'HBOX_LOG_FORMAT=text',
      'BACKREST_HOSTNAME=clienthub-test',
      'BACKREST_LOCAL_REPOS_DIR=/srv/hub/backups',
      'HOUSEHOLD_NAME=SyntheticHub',
      'DISK_USAGE_THRESHOLD=85',
      `GEMINI_API_KEY=${SYNTHETIC_SECRET_SENTINELS[4]}`,
      'MEALIE_OPENAI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/',
      'MEALIE_OPENAI_MODEL=gemini-2.5-flash',
      'MEALIE_OPENAI_ENABLE_IMAGE_SERVICES=false',
      'HEALTHCHECK_URL=https://hc-ping.synthetic.example/check',
      'SMART_DEVICE=/dev/nvme0n1',
      'HUB_GIT_REMOTE=origin',
      'HUB_GIT_BRANCH=main',
    ].join('\n');

    const fullReport = validateEnv(parseEnvContent(all47Env));
    assert.equal(fullReport.valid, true);
    assert.deepEqual(fullReport.presentKeysByTier.unclassified, []);
    const totalClassified =
      fullReport.presentKeysByTier.required.length +
      fullReport.presentKeysByTier.optional.length +
      fullReport.presentKeysByTier['feature-dependent'].length +
      fullReport.presentKeysByTier.derived.length;
    assert.equal(totalClassified, 47);

    // Minimal required-only set (includes HBOX_AUTH_API_KEY_PEPPER)
    const minimalEnv = [
      'HUB_DOMAIN=hub.synthetic.example',
      `IMMICH_DB_PASSWORD=${SYNTHETIC_SECRET_SENTINELS[0]}`,
      `PAPERLESS_DB_PASSWORD=${SYNTHETIC_SECRET_SENTINELS[1]}`,
      `PAPERLESS_SECRET_KEY=${SYNTHETIC_SECRET_SENTINELS[2]}`,
      'HBOX_AUTH_API_KEY_PEPPER=SYNTHETIC_HOMEBOX_PEPPER_112233',
      'PAPERLESS_URL=https://hub.synthetic.example:8443',
      'MEALIE_BASE_URL=https://hub.synthetic.example:9443',
    ].join('\n');

    const minimalReport = validateEnv(parseEnvContent(minimalEnv));
    assert.equal(minimalReport.valid, true);
    assert.deepEqual(minimalReport.missingRequired, []);
    assert.deepEqual(minimalReport.derivedErrors, []);
  });
});
