import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyEnvKey, parseEnvContent, validateEnv } from '../src/env.js';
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
      `MEALIE_DB_PASSWORD=${SYNTHETIC_SECRET_SENTINELS[4]}`,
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
    assert.ok(report.missingRequired.includes('TZ'));
    assert.ok(report.missingRequired.includes('IMMICH_DB_PASSWORD'));
    assert.ok(report.missingRequired.includes('MEALIE_DB_PASSWORD'));
  });

  it('handles optional integrations gracefully whether absent or present', () => {
    const withoutOptional = validateEnv(parseEnvContent(buildValidSyntheticEnv()));
    assert.equal(withoutOptional.valid, true);
    assert.equal(classifyEnvKey('TAILSCALE_AUTHKEY'), 'optional');

    const withOptional = validateEnv(
      parseEnvContent(
        buildValidSyntheticEnv({
          TAILSCALE_AUTHKEY: 'tskey-auth-synthetic-000',
          NOTIFY_EMAIL: 'ops@synthetic.example',
        }),
      ),
    );
    assert.equal(withOptional.valid, true);
    assert.ok(withOptional.presentKeysByTier.optional.includes('TAILSCALE_AUTHKEY'));
    assert.ok(withOptional.presentKeysByTier.optional.includes('NOTIFY_EMAIL'));
  });

  it('enforces feature-dependent variables only when their toggle is enabled', () => {
    const disabled = validateEnv(
      parseEnvContent(buildValidSyntheticEnv({ SMTP_ENABLED: 'false' })),
    );
    assert.equal(disabled.valid, true);
    assert.equal(disabled.missingFeatureDependent.length, 0);

    const enabledMissing = validateEnv(
      parseEnvContent(buildValidSyntheticEnv({ SMTP_ENABLED: 'true', SMTP_HOST: 'smtp.synthetic.example' })),
    );
    assert.equal(enabledMissing.valid, false);
    const missingKeys = enabledMissing.missingFeatureDependent.map((m) => m.key).sort();
    assert.deepEqual(missingKeys, ['SMTP_PASSWORD', 'SMTP_PORT', 'SMTP_USER']);

    const enabledComplete = validateEnv(
      parseEnvContent(
        buildValidSyntheticEnv({
          SMTP_ENABLED: 'true',
          SMTP_HOST: 'smtp.synthetic.example',
          SMTP_PORT: '587',
          SMTP_USER: 'mailer',
          SMTP_PASSWORD: 'synthetic-smtp-password',
        }),
      ),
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
});
