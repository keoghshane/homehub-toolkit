import assert from 'node:assert/strict';
import { chmodSync, rmSync } from 'node:fs';
import { describe, it } from 'node:test';
import { checkDbDumpsDir, runPreflight } from '../src/preflight.js';
import { createSyntheticFixture, SYNTHETIC_SECRET_SENTINELS } from './helpers.js';

describe('preflight.ts', () => {
  it('fails when db-dumps is root-owned (uid 0)', async () => {
    const fakeStat = (async () => ({
      isDirectory: () => true,
      uid: 0,
      mode: 0o755,
    })) as unknown as typeof import('node:fs/promises').stat;

    const result = await checkDbDumpsDir('/tmp/synthetic-root-owned', { statFn: fakeStat });
    assert.equal(result.status, 'fail');
    assert.equal(result.errorCode, 'DB_DUMPS_ROOT_OWNED');
  });
  it('passes for a valid vm profile fixture and checks compose.vm.yaml', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.2.0', includeComposeVm: true });
    try {
      const result = await runPreflight({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        profile: 'vm',
      });

      assert.equal(result.status, 'pass');
      assert.equal(result.templateVersion, 'v1.2.0');
      assert.match(result.templateCommit, /^[0-9a-f]{40}$/);
      assert.equal(result.checks.find((c) => c.check === 'profile.compose_vm')?.status, 'pass');
      assert.equal(result.checks.find((c) => c.check === 'storage.db_dumps')?.status, 'pass');

      const serialized = JSON.stringify(result);
      for (const secret of SYNTHETIC_SECRET_SENTINELS) {
        assert.equal(serialized.includes(secret), false);
      }
    } finally {
      fixture.cleanup();
    }
  });

  it('distinguishes vm vs hardware profile when compose.vm.yaml is absent', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.2.0', includeComposeVm: false });
    try {
      const hwResult = await runPreflight({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        profile: 'hardware',
      });
      assert.equal(hwResult.status, 'pass');
      assert.equal(hwResult.checks.find((c) => c.check === 'profile.compose_vm')?.status, 'skip');

      const vmResult = await runPreflight({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        profile: 'vm',
      });
      assert.equal(vmResult.status, 'fail');
      const vmCheck = vmResult.checks.find((c) => c.check === 'profile.compose_vm');
      assert.equal(vmCheck?.status, 'fail');
      assert.equal(vmCheck?.errorCode, 'COMPOSE_VM_MISSING');
    } finally {
      fixture.cleanup();
    }
  });

  it('fails when db-dumps is missing or non-writable', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.2.0', includeComposeVm: true });
    try {
      // Non-writable db-dumps
      chmodSync(fixture.dbDumpsDir, 0o555);
      const readOnlyResult = await runPreflight({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        profile: 'hardware',
      });
      assert.equal(readOnlyResult.status, 'fail');
      assert.equal(
        readOnlyResult.checks.find((c) => c.check === 'storage.db_dumps')?.errorCode,
        'DB_DUMPS_NOT_WRITABLE',
      );

      // Restore permissions so we can remove it and test missing
      chmodSync(fixture.dbDumpsDir, 0o755);
      rmSync(fixture.dbDumpsDir, { recursive: true, force: true });

      const missingResult = await runPreflight({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        profile: 'hardware',
      });
      assert.equal(missingResult.status, 'fail');
      assert.equal(
        missingResult.checks.find((c) => c.check === 'storage.db_dumps')?.errorCode,
        'DB_DUMPS_DIR_MISSING',
      );
    } finally {
      chmodSync(fixture.dataDir, 0o755);
      fixture.cleanup();
    }
  });

  it('warns on incompatible template git tag', async () => {
    const fixture = createSyntheticFixture({ tag: 'v0.9.0', includeComposeVm: true });
    try {
      const result = await runPreflight({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        profile: 'hardware',
      });
      assert.equal(result.status, 'warn');
      assert.equal(result.templateVersion, 'v0.9.0');
      assert.equal(
        result.checks.find((c) => c.check === 'template.compatibility')?.errorCode,
        'TEMPLATE_VERSION_MISMATCH',
      );
    } finally {
      fixture.cleanup();
    }
  });
});
