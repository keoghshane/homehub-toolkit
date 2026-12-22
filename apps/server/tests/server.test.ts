import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import { buildServer, LOOPBACK_HOST, resolveToolkitPort } from '../src/server.js';

const SECRET_SENTINEL = 'SERVER_TEST_SECRET_VALUE_987654321';
const SUBPROCESS_SECRET = 'SERVER_RAW_SUBPROCESS_LEAK_123456789';

function createServerFixture(): {
  rootDir: string;
  templateDir: string;
  dataDir: string;
  dbPath: string;
  cleanup: () => void;
} {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), 'homehub-server-test-'));
  const templateDir = path.join(rootDir, 'template');
  const dataDir = path.join(rootDir, 'data');
  const dbDumpsDir = path.join(dataDir, 'db-dumps');
  const dbPath = path.join(rootDir, 'toolkit.db');

  mkdirSync(path.join(templateDir, 'scripts'), { recursive: true });
  mkdirSync(dbDumpsDir, { recursive: true });

  writeFileSync(path.join(templateDir, 'compose.yaml'), 'services: {}\n', 'utf8');
  writeFileSync(path.join(templateDir, 'compose.vm.yaml'), 'services: {}\n', 'utf8');

  const envContent = [
    'HUB_DOMAIN=hub.api.example',
    'TZ=UTC',
    `IMMICH_DB_PASSWORD="${SECRET_SENTINEL}#1=2"`,
    `PAPERLESS_DB_PASSWORD='${SECRET_SENTINEL}_p'`,
    `PAPERLESS_SECRET_KEY=${SECRET_SENTINEL}_k`,
    `PAPERLESS_ADMIN_PASSWORD=${SECRET_SENTINEL}_a`,
    `HBOX_AUTH_API_KEY_PEPPER=${SECRET_SENTINEL}_hb`,
    `HUB_DATA_DIR=${dataDir}`,
    'PAPERLESS_URL=https://hub.api.example:8443',
    'MEALIE_BASE_URL=https://hub.api.example:9443',
  ].join('\n') + '\n';
  writeFileSync(path.join(templateDir, '.env'), envContent, 'utf8');

  const script = [
    '#!/usr/bin/env bash',
    'sleep 0.15',
    `echo "RAW_LEAK=${SUBPROCESS_SECRET}"`,
    'echo "disk / (/dev/vda1): OK (48% < 85%)"',
    'echo "containers: OK (12/12 running/healthy)"',
    'if [[ "$*" == *"--skip-smart"* ]]; then',
    '  echo "smart: SKIPPED (--skip-smart)"',
    'fi',
    'exit 0',
  ].join('\n') + '\n';
  const scriptPath = path.join(templateDir, 'scripts', 'healthcheck.sh');
  writeFileSync(scriptPath, script, 'utf8');
  chmodSync(scriptPath, 0o755);

  const validGz = gzipSync(Buffer.from('-- synthetic dump\nSELECT 1;\n', 'utf8'));
  writeFileSync(path.join(dbDumpsDir, 'immich-postgres-2026-12-16.sql.gz'), validGz);
  writeFileSync(path.join(dbDumpsDir, 'paperless-db-2026-12-16.sql.gz'), validGz);

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Synthetic Test',
    GIT_AUTHOR_EMAIL: 'synthetic@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic Test',
    GIT_COMMITTER_EMAIL: 'synthetic@example.invalid',
  };
  execFileSync('git', ['init', '-q'], { cwd: templateDir, env: gitEnv });
  execFileSync('git', ['add', 'compose.yaml', 'compose.vm.yaml', 'scripts/healthcheck.sh'], {
    cwd: templateDir,
    env: gitEnv,
  });
  execFileSync('git', ['commit', '-q', '-m', 'Synthetic API fixture'], { cwd: templateDir, env: gitEnv });
  execFileSync('git', ['tag', 'v1.2.0'], { cwd: templateDir, env: gitEnv });

  return {
    rootDir,
    templateDir,
    dataDir,
    dbPath,
    cleanup: () => rmSync(rootDir, { recursive: true, force: true }),
  };
}

describe('Fastify server API and loopback binding', () => {
  it('enforces loopback host constant and validates TOOLKIT_PORT override only', () => {
    assert.equal(LOOPBACK_HOST, '127.0.0.1');
    assert.equal(resolveToolkitPort({}), 4310);
    assert.equal(resolveToolkitPort({ TOOLKIT_PORT: '4399', TOOLKIT_HOST: '0.0.0.0' }), 4399);
    assert.throws(() => resolveToolkitPort({ TOOLKIT_PORT: '0' }), /INVALID_TOOLKIT_PORT/);
    assert.throws(() => resolveToolkitPort({ TOOLKIT_PORT: '70000' }), /INVALID_TOOLKIT_PORT/);
    assert.throws(() => resolveToolkitPort({ TOOLKIT_PORT: 'abc' }), /INVALID_TOOLKIT_PORT/);
  });

  it('serves all P1 endpoints, enforces diagnostics overlap lock, and leaks zero secrets', async () => {
    const fixture = createServerFixture();
    const backrestConfigPath = path.join(fixture.rootDir, 'backrest-config.json');
    writeFileSync(
      backrestConfigPath,
      JSON.stringify({
        repos: [{ id: 'offsite-id', uri: 's3:https://private.example/bucket', password: SECRET_SENTINEL }],
        plans: [{ id: 'plan-1', repo: 'offsite-id', disabled: false }],
      }),
      'utf8',
    );

    const { app } = buildServer({
      dbPath: fixture.dbPath,
      restoreDrillExecutor: {
        async checkDockerAvailable() {
          await new Promise((r) => setTimeout(r, 80));
          return { ok: true, durationMs: 80, errorCode: null };
        },
        async restoreTargetDump(params) {
          return { ok: true, tableCount: params.target === 'immich' ? 30 : 12, durationMs: 10, errorCode: null };
        },
      },
    });

    try {
      // GET /api/health
      const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
      assert.equal(healthRes.statusCode, 200);
      const healthJson = healthRes.json();
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.version, '0.2.0');
      assert.equal(healthJson.bindHost, '127.0.0.1');
      assert.equal(healthJson.compatibleTemplateVersion, 'v1.2.0');
      assert.equal(healthJson.restoreDrillRunning, false);

      // POST /api/preflight
      const preflightRes = await app.inject({
        method: 'POST',
        url: '/api/preflight',
        payload: { templateDir: fixture.templateDir, dataDir: fixture.dataDir, profile: 'vm' },
      });
      assert.equal(preflightRes.statusCode, 200);
      assert.equal(preflightRes.body.includes(SECRET_SENTINEL), false);
      const preflightJson = preflightRes.json();
      assert.equal(preflightJson.status, 'pass');
      assert.ok(preflightJson.runId);

      // POST /api/diagnostics/run with concurrent overlap check -> 409 Conflict
      const [diag1, diag2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/diagnostics/run',
          payload: { templateDir: fixture.templateDir, profile: 'vm' },
        }),
        app.inject({
          method: 'POST',
          url: '/api/diagnostics/run',
          payload: { templateDir: fixture.templateDir, profile: 'vm' },
        }),
      ]);
      const statuses = [diag1.statusCode, diag2.statusCode].sort();
      assert.deepEqual(statuses, [200, 409]);

      const okDiag = diag1.statusCode === 200 ? diag1 : diag2;
      const conflictDiag = diag1.statusCode === 409 ? diag1 : diag2;
      assert.equal(conflictDiag.json().errorCode, 'DIAGNOSTICS_ALREADY_RUNNING');
      assert.equal(okDiag.body.includes(SUBPROCESS_SECRET), false);
      assert.equal(okDiag.body.includes('RAW_LEAK'), false);
      const diagJson = okDiag.json();
      assert.deepEqual(diagJson.containers, { running: 12, total: 12 });
      assert.deepEqual(diagJson.diskRoot, { usedPercent: 48 });

      // POST /api/backups/inspect (includes read-only coverage with zero secret/URI leakage)
      const backupRes = await app.inject({
        method: 'POST',
        url: '/api/backups/inspect',
        payload: {
          templateDir: fixture.templateDir,
          dataDir: fixture.dataDir,
          backrestConfigPath,
        },
      });
      assert.equal(backupRes.statusCode, 200);
      assert.equal(backupRes.body.includes(SECRET_SENTINEL), false);
      assert.equal(backupRes.body.includes('private.example'), false);
      const backupJson = backupRes.json();
      assert.equal(backupJson.status, 'pass');
      assert.equal(backupJson.provesApplicationRecovery, false);
      assert.equal(backupJson.coverage.offsite.configured, true);
      assert.equal(backupJson.coverage.offsite.remoteProbed, false);
      assert.deepEqual(backupJson.coverage.offsite.schemes, ['s3']);

      // POST /api/backups/restore-drill with concurrent overlap check -> 409 Conflict
      const [drill1, drill2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/backups/restore-drill',
          payload: { templateDir: fixture.templateDir, dataDir: fixture.dataDir },
        }),
        app.inject({
          method: 'POST',
          url: '/api/backups/restore-drill',
          payload: { templateDir: fixture.templateDir, dataDir: fixture.dataDir },
        }),
      ]);
      assert.deepEqual([drill1.statusCode, drill2.statusCode].sort(), [200, 409]);
      const okDrill = drill1.statusCode === 200 ? drill1 : drill2;
      const conflictDrill = drill1.statusCode === 409 ? drill1 : drill2;
      assert.equal(conflictDrill.json().errorCode, 'RESTORE_DRILL_ALREADY_RUNNING');
      const drillJson = okDrill.json();
      assert.equal(drillJson.status, 'pass');
      assert.equal(drillJson.provesSqlRestore, true);
      assert.equal(drillJson.provesApplicationRecovery, false);
      assert.ok(drillJson.runId);

      // GET /api/runs
      const runsRes = await app.inject({ method: 'GET', url: '/api/runs' });
      assert.equal(runsRes.statusCode, 200);
      const runsJson = runsRes.json();
      assert.equal(runsJson.runs.length, 4);
      const diagSummary = runsJson.runs.find((r: { kind: string }) => r.kind === 'diagnostics');
      assert.deepEqual(diagSummary?.containers, { running: 12, total: 12 });
      assert.deepEqual(diagSummary?.diskRoot, { usedPercent: 48 });
      const restoreSummary = runsJson.runs.find((r: { kind: string }) => r.kind === 'restore_drill');
      assert.equal(restoreSummary?.id, drillJson.runId);

      // GET /api/runs/:id
      const runDetailRes = await app.inject({
        method: 'GET',
        url: `/api/runs/${diagJson.runId}`,
      });
      assert.equal(runDetailRes.statusCode, 200);
      const runDetail = runDetailRes.json();
      assert.equal(runDetail.id, diagJson.runId);
      assert.deepEqual(runDetail.containers, { running: 12, total: 12 });
      assert.deepEqual(runDetail.diskRoot, { usedPercent: 48 });
      assert.ok(Array.isArray(runDetail.checks));
      assert.equal(runDetailRes.body.includes(SECRET_SENTINEL), false);

      // 404 on unknown run ID
      const missingRes = await app.inject({ method: 'GET', url: '/api/runs/does-not-exist' });
      assert.equal(missingRes.statusCode, 404);
      assert.equal(missingRes.json().errorCode, 'RUN_NOT_FOUND');
    } finally {
      await app.close();
      fixture.cleanup();
    }
  });

  it('serves prebuilt static UI assets with security headers and blocks traversal, dotfiles, and symlink escapes', async () => {
    const rootDir = mkdtempSync(path.join(os.tmpdir(), 'homehub-static-test-'));
    const webDistDir = path.join(rootDir, 'dist');
    const assetsDir = path.join(webDistDir, 'assets');
    const dbPath = path.join(rootDir, 'toolkit.db');
    const outsideSecretPath = path.join(rootDir, 'outside-secret.txt');

    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(path.join(webDistDir, 'index.html'), '<!doctype html><html><body>HomeHub UI</body></html>', 'utf8');
    writeFileSync(path.join(assetsDir, 'app-abc123.js'), 'console.log("ok");\n', 'utf8');
    writeFileSync(path.join(assetsDir, 'app-abc123.css'), 'body { color: #111; }\n', 'utf8');
    writeFileSync(path.join(webDistDir, '.env'), `SECRET=${SECRET_SENTINEL}\n`, 'utf8');
    writeFileSync(outsideSecretPath, `OUTSIDE=${SECRET_SENTINEL}\n`, 'utf8');
    symlinkSync(outsideSecretPath, path.join(webDistDir, 'escape.txt'));

    const { app, uiServed } = buildServer({ dbPath, webDistDir });

    try {
      assert.equal(uiServed, true);

      // /api/health reports uiServed: true
      const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
      assert.equal(healthRes.statusCode, 200);
      assert.equal(healthRes.json().uiServed, true);

      // Root serves index.html with no-cache and security headers
      const rootRes = await app.inject({ method: 'GET', url: '/' });
      assert.equal(rootRes.statusCode, 200);
      assert.match(String(rootRes.headers['content-type']), /^text\/html/);
      assert.equal(rootRes.headers['cache-control'], 'no-cache');
      assert.equal(rootRes.headers['x-content-type-options'], 'nosniff');
      assert.equal(rootRes.headers['x-frame-options'], 'DENY');
      assert.equal(rootRes.headers['referrer-policy'], 'no-referrer');
      assert.equal(rootRes.body.includes('HomeHub UI'), true);

      // HEAD / succeeds with empty body
      const headRes = await app.inject({ method: 'HEAD', url: '/' });
      assert.equal(headRes.statusCode, 200);
      assert.equal(headRes.body, '');

      // Extensionless SPA routes fall back to index.html
      const spaRes = await app.inject({ method: 'GET', url: '/settings' });
      assert.equal(spaRes.statusCode, 200);
      assert.equal(spaRes.body.includes('HomeHub UI'), true);

      // Hashed JS and CSS assets get proper MIME types and immutable caching
      const jsRes = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
      assert.equal(jsRes.statusCode, 200);
      assert.match(String(jsRes.headers['content-type']), /^application\/javascript/);
      assert.equal(jsRes.headers['cache-control'], 'public, max-age=31536000, immutable');

      const cssRes = await app.inject({ method: 'GET', url: '/assets/app-abc123.css' });
      assert.equal(cssRes.statusCode, 200);
      assert.match(String(cssRes.headers['content-type']), /^text\/css/);

      // Missing asset returns 404 (not index.html)
      const missingAsset = await app.inject({ method: 'GET', url: '/assets/missing.js' });
      assert.equal(missingAsset.statusCode, 404);
      assert.equal(missingAsset.json().errorCode, 'NOT_FOUND');

      // Unknown /api/* route returns JSON 404 (never HTML fallback)
      const unknownApi = await app.inject({ method: 'GET', url: '/api/does-not-exist' });
      assert.equal(unknownApi.statusCode, 404);
      assert.equal(unknownApi.json().errorCode, 'NOT_FOUND');

      // Path traversal, dotfile, and symlink escape attempts are blocked
      for (const badPath of [
        '/../outside-secret.txt',
        '/%2e%2e/outside-secret.txt',
        '/.env',
        '/escape.txt',
      ]) {
        const res = await app.inject({ method: 'GET', url: badPath });
        assert.equal(res.statusCode, 404, `Expected 404 for ${badPath}`);
        assert.equal(res.body.includes(SECRET_SENTINEL), false, `Secret leaked for ${badPath}`);
      }
    } finally {
      await app.close();
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('falls back cleanly to API-only mode when webDistDir is null or missing', async () => {
    const rootDir = mkdtempSync(path.join(os.tmpdir(), 'homehub-apionly-test-'));
    const dbPath = path.join(rootDir, 'toolkit.db');
    const { app, uiServed } = buildServer({ dbPath, webDistDir: null });

    try {
      assert.equal(uiServed, false);

      const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
      assert.equal(healthRes.statusCode, 200);
      assert.equal(healthRes.json().uiServed, false);

      const rootRes = await app.inject({ method: 'GET', url: '/' });
      assert.equal(rootRes.statusCode, 404);
      assert.equal(rootRes.json().errorCode, 'NOT_FOUND');
    } finally {
      await app.close();
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('serves photo migration and budget assistant tool endpoints with overlap locking and zero raw leakage', async () => {
    const rootDir = mkdtempSync(path.join(os.tmpdir(), 'homehub-tools-test-'));
    const photoSrc = path.join(rootDir, 'src-photos');
    const photoDst = path.join(rootDir, 'dst-photos');
    const dbPath = path.join(rootDir, 'toolkit.db');
    mkdirSync(photoSrc, { recursive: true });
    writeFileSync(path.join(photoSrc, 'family_private_shot.jpg'), Buffer.from('IMG_BYTES_12345'));

    const { app, photoLock } = buildServer({ dbPath, webDistDir: null });
    try {
      const scanRes = await app.inject({
        method: 'POST',
        url: '/api/tools/photos/scan',
        payload: { sourceDir: photoSrc, computeHashes: true },
      });
      assert.equal(scanRes.statusCode, 200);
      assert.equal(scanRes.json().mediaFiles, 1);
      assert.equal(scanRes.body.includes('family_private_shot'), false);

      // Disabled-by-default 403 gating for mutating & token-bearing endpoints
      const disabledMigrateRes = await app.inject({
        method: 'POST',
        url: '/api/tools/photos/migrate',
        payload: { sourceDir: photoSrc, destDir: photoDst, layout: 'preserve' },
      });
      assert.equal(disabledMigrateRes.statusCode, 403);
      assert.equal(disabledMigrateRes.json().errorCode, 'OPERATOR_MUTATIONS_DISABLED');

      const disabledImmichRes = await app.inject({
        method: 'POST',
        url: '/api/tools/immich/status',
        payload: { baseUrl: 'http://127.0.0.1:2283' },
      });
      assert.equal(disabledImmichRes.statusCode, 403);
      assert.equal(disabledImmichRes.json().errorCode, 'OPERATOR_API_CALLS_DISABLED');

      const disabledMealieRes = await app.inject({
        method: 'POST',
        url: '/api/tools/mealie/preload',
        payload: { baseUrl: 'http://127.0.0.1:9925', apiKey: 'test-token' },
      });
      assert.equal(disabledMealieRes.statusCode, 403);
      assert.equal(disabledMealieRes.json().errorCode, 'OPERATOR_API_CALLS_DISABLED');

      const prevMutate = process.env.TOOLKIT_ALLOW_OPERATOR_MUTATIONS;
      process.env.TOOLKIT_ALLOW_OPERATOR_MUTATIONS = '1';
      try {
        photoLock.tryAcquire();
        const lockedRes = await app.inject({
          method: 'POST',
          url: '/api/tools/photos/migrate',
          payload: { sourceDir: photoSrc, destDir: photoDst, layout: 'preserve' },
        });
        assert.equal(lockedRes.statusCode, 409);
        assert.equal(lockedRes.json().errorCode, 'PHOTO_MIGRATION_ALREADY_RUNNING');
        photoLock.release();

        const migrateRes = await app.inject({
          method: 'POST',
          url: '/api/tools/photos/migrate',
          payload: { sourceDir: photoSrc, destDir: photoDst, layout: 'preserve' },
        });
        assert.equal(migrateRes.statusCode, 200);
        assert.equal(migrateRes.json().copiedFiles, 1);
        assert.equal(migrateRes.json().originalsPreserved, true);
      } finally {
        if (prevMutate === undefined) {
          delete process.env.TOOLKIT_ALLOW_OPERATOR_MUTATIONS;
        } else {
          process.env.TOOLKIT_ALLOW_OPERATOR_MUTATIONS = prevMutate;
        }
      }

      const modelRes = await app.inject({ method: 'GET', url: '/api/tools/budget/model' });
      assert.equal(modelRes.statusCode, 200);
      assert.ok(Array.isArray(modelRes.json().groups));

      const privateMemo = 'PRIVATE_ACCOUNT_MEMO_112233';
      const analyzeRes = await app.inject({
        method: 'POST',
        url: '/api/tools/budget/analyze',
        payload: {
          csvText: `Date,Description,Amount\n2026-12-01,"${privateMemo}",-42.00\n2026-12-02,"Employer Payroll",1000.00`,
          startingBalanceCents: 10000,
          expectedEndingBalanceCents: 105800,
        },
      });
      assert.equal(analyzeRes.statusCode, 200);
      assert.equal(analyzeRes.json().transactionCount, 2);
      assert.equal(analyzeRes.json().reconciliation.status, 'balanced');
      assert.equal(analyzeRes.body.includes(privateMemo), false);
    } finally {
      await app.close();
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
