import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DiagnosticsLock,
  DiagnosticsOverlapError,
  parseHealthcheckOutput,
  runDiagnostics,
} from '../src/health.js';
import { createSyntheticFixture, SYNTHETIC_SECRET_SENTINELS } from './helpers.js';

describe('health.ts and health-parser.ts', () => {
  it('runs --dry-run for hardware and --dry-run --skip-smart for vm profile', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    try {
      const lock = new DiagnosticsLock();
      const hw = await runDiagnostics({
        templateDir: fixture.templateDir,
        profile: 'hardware',
        lock,
      });
      assert.deepEqual(hw.commandArgs, ['--dry-run']);
      assert.equal(hw.status, 'pass');
      assert.equal(hw.checks.find((c) => c.check === 'smart_health')?.status, 'pass');

      const vm = await runDiagnostics({
        templateDir: fixture.templateDir,
        profile: 'vm',
        lock,
      });
      assert.deepEqual(vm.commandArgs, ['--dry-run', '--skip-smart']);
      assert.equal(vm.status, 'pass');
      assert.equal(vm.checks.find((c) => c.check === 'smart_health')?.status, 'skip');
    } finally {
      fixture.cleanup();
    }
  });

  it('prevents overlapping diagnostic runs via lock and releases lock cleanly', async () => {
    const slowScript = [
      '#!/usr/bin/env bash',
      'sleep 0.3',
      'echo "[PASS] slow_check (300ms)"',
      'exit 0',
    ].join('\n') + '\n';
    const fixture = createSyntheticFixture({ healthcheckScript: slowScript });
    try {
      const lock = new DiagnosticsLock();
      const firstRunPromise = runDiagnostics({
        templateDir: fixture.templateDir,
        profile: 'vm',
        lock,
      });

      await assert.rejects(
        () =>
          runDiagnostics({
            templateDir: fixture.templateDir,
            profile: 'vm',
            lock,
          }),
        (err: unknown) => err instanceof DiagnosticsOverlapError && err.errorCode === 'DIAGNOSTICS_ALREADY_RUNNING',
      );

      const firstResult = await firstRunPromise;
      assert.equal(firstResult.status, 'pass');
      assert.equal(lock.isLocked(), false);
    } finally {
      fixture.cleanup();
    }
  });

  it('handles subprocess timeout cleanly without leaking raw output', async () => {
    const secretLeak = SYNTHETIC_SECRET_SENTINELS[6];
    const hangingScript = [
      '#!/usr/bin/env bash',
      `echo "DEBUG_SECRET=${secretLeak}"`,
      `echo "STDERR_SECRET=${secretLeak}" >&2`,
      'sleep 5',
    ].join('\n') + '\n';

    const fixture = createSyntheticFixture({ healthcheckScript: hangingScript });
    try {
      const lock = new DiagnosticsLock();
      const result = await runDiagnostics({
        templateDir: fixture.templateDir,
        profile: 'vm',
        timeoutMs: 120,
        lock,
      });

      assert.equal(result.status, 'fail');
      assert.equal(result.checks.length, 1);
      assert.equal(result.checks[0]?.errorCode, 'EXEC_TIMEOUT');
      assert.equal(lock.isLocked(), false);

      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes(secretLeak), false);
    } finally {
      fixture.cleanup();
    }
  });

  it('redacts raw subprocess output and arbitrary error prose from normalized checks', async () => {
    const secretLeak = SYNTHETIC_SECRET_SENTINELS[6];
    const leakyScript = [
      '#!/usr/bin/env bash',
      `echo "RAW_BANNER password=${secretLeak}"`,
      `echo "[PASS] docker_daemon (10ms) extra=${secretLeak}"`,
      `echo "[FAIL] immich_db password=${secretLeak} code=DB_CONN_ERR"`,
      `echo "FAIL: paperless_api token=${secretLeak}"`,
      `echo "STDERR_LEAK=${secretLeak}" >&2`,
      'exit 1',
    ].join('\n') + '\n';

    const fixture = createSyntheticFixture({ healthcheckScript: leakyScript });
    try {
      const lock = new DiagnosticsLock();
      const result = await runDiagnostics({
        templateDir: fixture.templateDir,
        profile: 'hardware',
        lock,
      });

      assert.equal(result.status, 'fail');
      assert.deepEqual(result.checks, [
        { check: 'docker_daemon', status: 'pass', durationMs: 10, errorCode: null },
        { check: 'immich_db', status: 'fail', durationMs: 0, errorCode: 'DB_CONN_ERR' },
        { check: 'paperless_api', status: 'fail', durationMs: 0, errorCode: 'CHECK_FAILED' },
      ]);

      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes(secretLeak), false);
      assert.equal(serialized.includes('RAW_BANNER'), false);
      assert.equal(serialized.includes('STDERR_LEAK'), false);
    } finally {
      fixture.cleanup();
    }
  });

  it('parses JSON, key-value, bracketed, and colon formats through decoupled parser', () => {
    const raw = [
      '{"check":"caddy_tls","status":"pass","durationMs":21,"rawSecret":"DO_NOT_KEEP"}',
      'check=redis_ping status=warn duration_ms=7 error_code=HIGH_LATENCY',
      'disk_root: PASS (4ms)',
    ].join('\n');

    const checks = parseHealthcheckOutput(raw, 0, 50);
    assert.deepEqual(checks, [
      { check: 'caddy_tls', status: 'pass', durationMs: 21, errorCode: null },
      { check: 'redis_ping', status: 'warn', durationMs: 7, errorCode: 'HIGH_LATENCY' },
      { check: 'disk_root', status: 'pass', durationMs: 4, errorCode: null },
    ]);
    assert.equal(JSON.stringify(checks).includes('DO_NOT_KEEP'), false);
  });

  it('parses exact client-hub-template v1.1.0 dry-run output without leaking host, device, or banner text', () => {
    const raw = [
      'status=PASS failures=0',
      'host=clienthub-test time=2026-12-17T00:59:28Z',
      'disk / (/dev/mapper/ubuntu--vg-ubuntu--lv): OK (51% < 85%)',
      'smart: SKIPPED (--skip-smart)',
      'containers: OK (12/12 running/healthy)',
      '[healthcheck] Dry-run mode: skipping HTTP ping.',
    ].join('\n');

    const checks = parseHealthcheckOutput(raw, 0, 42);
    assert.deepEqual(checks, [
      { check: 'disk.root', status: 'pass', durationMs: 0, errorCode: null },
      { check: 'smart', status: 'skip', durationMs: 0, errorCode: null },
      { check: 'containers', status: 'pass', durationMs: 0, errorCode: null },
    ]);

    const serialized = JSON.stringify(checks);
    const forbiddenSubstrings = [
      'clienthub-test',
      '2026-12-17T00:59:28Z',
      '/dev/mapper/ubuntu--vg-ubuntu--lv',
      'ubuntu--vg',
      '51%',
      '--skip-smart',
      '12/12',
      '[healthcheck]',
      'Dry-run mode',
      'HTTP ping',
    ];
    for (const token of forbiddenSubstrings) {
      assert.equal(serialized.includes(token), false, `Unexpected leaked token: ${token}`);
    }
  });

  it('parses failing disk lines and INFO smart skipped lines without leaking raw prose', () => {
    const raw = [
      'status=FAIL failures=2',
      'host=clienthub-test time=2026-12-17T01:00:00Z',
      'disk / (/dev/mapper/ubuntu--vg-ubuntu--lv): FAIL (92% >= 85%)',
      'disk /srv/hub (/dev/sdb1): FAIL (95% >= 85%)',
      'INFO: smart check skipped (detect_virt: kvm)',
      'containers: OK (12/12 running/healthy)',
    ].join('\n');

    const checks = parseHealthcheckOutput(raw, 1, 55);
    assert.deepEqual(checks, [
      { check: 'disk.root', status: 'fail', durationMs: 0, errorCode: 'CHECK_FAILED' },
      { check: 'disk.srv_hub', status: 'fail', durationMs: 0, errorCode: 'CHECK_FAILED' },
      { check: 'smart', status: 'skip', durationMs: 0, errorCode: null },
      { check: 'containers', status: 'pass', durationMs: 0, errorCode: null },
    ]);

    const serialized = JSON.stringify(checks);
    const forbiddenSubstrings = [
      'clienthub-test',
      '/dev/mapper/ubuntu--vg-ubuntu--lv',
      '/dev/sdb1',
      '92%',
      '95%',
      'detect_virt',
      'kvm',
      '12/12',
    ];
    for (const token of forbiddenSubstrings) {
      assert.equal(serialized.includes(token), false, `Unexpected leaked token: ${token}`);
    }
  });
});
