import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkImmichStatus, detectImmichGo } from '../src/immich-integration.js';

describe('immich-integration.ts', () => {
  it('rejects non-HTTP(S) URLs without leaking api keys', async () => {
    const fakeKey = 'SECRET_IMMICH_API_KEY_9988';
    const res = await checkImmichStatus({ baseUrl: 'file:///etc/passwd', apiKey: fakeKey });
    assert.equal(res.status, 'fail');
    assert.equal(res.reachable, false);
    assert.equal(res.errorCode, 'INVALID_URL');
    assert.equal(JSON.stringify(res).includes(fakeKey), false);
  });

  it('returns structured status from detectImmichGo without throwing', async () => {
    const status = await detectImmichGo();
    assert.equal(typeof status.installed, 'boolean');
    assert.ok(status.suggestedCommand.includes('immich-go upload from-google-photos'));
    assert.ok(status.suggestedCommand.includes('--dry-run'));
  });
});
