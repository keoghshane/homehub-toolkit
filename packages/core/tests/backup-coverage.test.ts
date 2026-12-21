import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { inspectBackupsCoverage } from '../src/backup-coverage.js';

const SECRET_PASSWORD = 'BACKREST_SUPER_SECRET_PASSWORD_991122';
const SECRET_BUCKET_URI = 's3:https://secret-bucket-endpoint.internal.example/private-family-vault';

function createTempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'homehub-coverage-test-'));
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function createResticRepo(repoDir: string, snapshotAgesHours: number[], nowMs: number): void {
  mkdirSync(path.join(repoDir, 'snapshots'), { recursive: true });
  mkdirSync(path.join(repoDir, 'keys'), { recursive: true });
  writeFileSync(path.join(repoDir, 'config'), '{"id":"synthetic-repo"}\n', 'utf8');
  for (let i = 0; i < snapshotAgesHours.length; i += 1) {
    const snapPath = path.join(repoDir, 'snapshots', `snap${String(i).padStart(4, '0')}`);
    writeFileSync(snapPath, 'synthetic-encrypted-snapshot-blob', 'utf8');
    const ageMs = snapshotAgesHours[i]! * 3_600_000;
    const targetTime = new Date(nowMs - ageMs);
    utimesSync(snapPath, targetTime, targetTime);
  }
}

describe('backup-coverage.ts (read-only local restic and Backrest offsite inspector)', () => {
  it('skips cleanly when local repos and Backrest config are not configured', async () => {
    const tmp = createTempDir();
    try {
      const { coverage, checks } = await inspectBackupsCoverage({
        effectiveDataDir: tmp.dir,
        maxAgeHours: 36,
        nowMs: Date.now(),
      });

      assert.equal(coverage.local.configured, false);
      assert.equal(coverage.local.status, 'skip');
      assert.equal(coverage.local.errorCode, 'LOCAL_BACKUP_NOT_CONFIGURED');
      assert.equal(coverage.offsite.configured, false);
      assert.equal(coverage.offsite.configPresent, false);
      assert.equal(coverage.offsite.remoteProbed, false);
      assert.equal(coverage.offsite.status, 'skip');
      assert.equal(coverage.offsite.errorCode, 'OFFSITE_BACKUP_NOT_CONFIGURED');

      assert.equal(checks.find((c) => c.check === 'backup.local.repo')?.status, 'skip');
      assert.equal(checks.find((c) => c.check === 'backup.offsite.config')?.status, 'skip');
    } finally {
      tmp.cleanup();
    }
  });

  it('passes when local restic repo contains fresh snapshots', async () => {
    const tmp = createTempDir();
    try {
      const nowMs = Date.now();
      const reposRoot = path.join(tmp.dir, 'backrest', 'repos');
      createResticRepo(path.join(reposRoot, 'local-main'), [24, 2], nowMs);

      const { coverage, checks } = await inspectBackupsCoverage({
        effectiveDataDir: tmp.dir,
        maxAgeHours: 36,
        nowMs,
      });

      assert.equal(coverage.local.configured, true);
      assert.equal(coverage.local.repoCount, 1);
      assert.equal(coverage.local.snapshotCount, 2);
      assert.ok(coverage.local.ageHours !== null && coverage.local.ageHours <= 2.1);
      assert.equal(coverage.local.status, 'pass');
      assert.equal(coverage.local.errorCode, null);

      assert.equal(checks.find((c) => c.check === 'backup.local.repo')?.status, 'pass');
      assert.equal(checks.find((c) => c.check === 'backup.local.snapshots')?.status, 'pass');
    } finally {
      tmp.cleanup();
    }
  });

  it('flags stale snapshots, empty snapshots directory, and unreadable snapshots', async () => {
    const tmp = createTempDir();
    try {
      const nowMs = Date.now();

      // Stale snapshot
      const staleDir = path.join(tmp.dir, 'stale-repo');
      createResticRepo(staleDir, [72], nowMs);
      const staleRes = await inspectBackupsCoverage({
        effectiveDataDir: tmp.dir,
        localReposDir: staleDir,
        maxAgeHours: 36,
        nowMs,
      });
      assert.equal(staleRes.coverage.local.status, 'fail');
      assert.equal(staleRes.coverage.local.errorCode, 'BACKUP_STALE');

      // Zero snapshots
      const emptyDir = path.join(tmp.dir, 'empty-repo');
      createResticRepo(emptyDir, [], nowMs);
      const emptyRes = await inspectBackupsCoverage({
        effectiveDataDir: tmp.dir,
        localReposDir: emptyDir,
        maxAgeHours: 36,
        nowMs,
      });
      assert.equal(emptyRes.coverage.local.status, 'fail');
      assert.equal(emptyRes.coverage.local.errorCode, 'LOCAL_BACKUP_NO_SNAPSHOTS');

      // Unreadable snapshots directory
      const lockedDir = path.join(tmp.dir, 'locked-repo');
      createResticRepo(lockedDir, [1], nowMs);
      const snapDir = path.join(lockedDir, 'snapshots');
      chmodSync(snapDir, 0o000);
      try {
        const lockedRes = await inspectBackupsCoverage({
          effectiveDataDir: tmp.dir,
          localReposDir: lockedDir,
          maxAgeHours: 36,
          nowMs,
        });
        assert.equal(lockedRes.coverage.local.status, 'fail');
        assert.equal(lockedRes.coverage.local.errorCode, 'LOCAL_BACKUP_UNREADABLE');
      } finally {
        chmodSync(snapDir, 0o750);
      }
    } finally {
      tmp.cleanup();
    }
  });

  it('parses Backrest offsite config strictly in memory and leaks zero URIs, passwords, or bucket names', async () => {
    const tmp = createTempDir();
    try {
      const configPath = path.join(tmp.dir, 'config.json');
      writeFileSync(
        configPath,
        JSON.stringify({
          repos: [
            {
              id: 'family-offsite-secret-id',
              uri: SECRET_BUCKET_URI,
              password: SECRET_PASSWORD,
              env: [`AWS_SECRET_ACCESS_KEY=${SECRET_PASSWORD}`],
            },
            {
              id: 'local-only',
              uri: '/srv/hub/local-repo',
              password: SECRET_PASSWORD,
            },
          ],
          plans: [
            {
              id: 'nightly-offsite',
              repo: 'family-offsite-secret-id',
              disabled: false,
            },
          ],
        }),
        'utf8',
      );

      const res = await inspectBackupsCoverage({
        effectiveDataDir: tmp.dir,
        backrestConfigPath: configPath,
        maxAgeHours: 36,
        nowMs: Date.now(),
      });

      assert.equal(res.coverage.offsite.configured, true);
      assert.equal(res.coverage.offsite.configPresent, true);
      assert.equal(res.coverage.offsite.repoCount, 1);
      assert.equal(res.coverage.offsite.activePlanCount, 1);
      assert.deepEqual(res.coverage.offsite.schemes, ['s3']);
      assert.equal(res.coverage.offsite.remoteProbed, false);
      assert.equal(res.coverage.offsite.status, 'pass');
      assert.equal(res.coverage.offsite.errorCode, null);

      const serialized = JSON.stringify(res);
      assert.equal(serialized.includes(SECRET_PASSWORD), false);
      assert.equal(serialized.includes(SECRET_BUCKET_URI), false);
      assert.equal(serialized.includes('secret-bucket-endpoint'), false);
      assert.equal(serialized.includes('private-family-vault'), false);
      assert.equal(serialized.includes('family-offsite-secret-id'), false);
    } finally {
      tmp.cleanup();
    }
  });

  it('warns on offsite repo without active plan and flags invalid/unreadable configs cleanly', async () => {
    const tmp = createTempDir();
    try {
      // No active plan (disabled: true)
      const noPlanPath = path.join(tmp.dir, 'no-plan.json');
      writeFileSync(
        noPlanPath,
        JSON.stringify({
          repos: [{ id: 'b2-repo', uri: 'b2:secret-bucket:/prefix', password: SECRET_PASSWORD }],
          plans: [{ id: 'p1', repo: 'b2-repo', disabled: true }],
        }),
        'utf8',
      );
      const noPlanRes = await inspectBackupsCoverage({
        effectiveDataDir: tmp.dir,
        backrestConfigPath: noPlanPath,
        maxAgeHours: 36,
        nowMs: Date.now(),
      });
      assert.equal(noPlanRes.coverage.offsite.status, 'warn');
      assert.equal(noPlanRes.coverage.offsite.errorCode, 'OFFSITE_PLAN_MISSING');
      assert.deepEqual(noPlanRes.coverage.offsite.schemes, ['b2']);
      assert.equal(JSON.stringify(noPlanRes).includes('secret-bucket'), false);

      // Invalid JSON
      const badJsonPath = path.join(tmp.dir, 'invalid.json');
      writeFileSync(badJsonPath, `{ "password": "${SECRET_PASSWORD}", broken`, 'utf8');
      const badJsonRes = await inspectBackupsCoverage({
        effectiveDataDir: tmp.dir,
        backrestConfigPath: badJsonPath,
        maxAgeHours: 36,
        nowMs: Date.now(),
      });
      assert.equal(badJsonRes.coverage.offsite.status, 'fail');
      assert.equal(badJsonRes.coverage.offsite.errorCode, 'BACKREST_CONFIG_INVALID');
      assert.equal(JSON.stringify(badJsonRes).includes(SECRET_PASSWORD), false);

      // Unreadable config
      const unreadablePath = path.join(tmp.dir, 'unreadable.json');
      writeFileSync(unreadablePath, '{}', 'utf8');
      chmodSync(unreadablePath, 0o000);
      try {
        const unreadableRes = await inspectBackupsCoverage({
          effectiveDataDir: tmp.dir,
          backrestConfigPath: unreadablePath,
          maxAgeHours: 36,
          nowMs: Date.now(),
        });
        assert.equal(unreadableRes.coverage.offsite.status, 'fail');
        assert.equal(unreadableRes.coverage.offsite.errorCode, 'BACKREST_CONFIG_UNREADABLE');
      } finally {
        chmodSync(unreadablePath, 0o640);
      }
    } finally {
      tmp.cleanup();
    }
  });
});
