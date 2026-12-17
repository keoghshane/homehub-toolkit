import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { RunLogDb } from '../src/db.js';
import { createSyntheticFixture, SYNTHETIC_SECRET_SENTINELS } from './helpers.js';

describe('db.ts SQLite run log', () => {
  it('persists and queries runs, numeric metrics, and normalized checks with zero secret or raw output storage', () => {
    const fixture = createSyntheticFixture();
    const dbPath = path.join(fixture.rootDir, 'data', 'toolkit.db');
    const db = new RunLogDb(dbPath);
    try {
      const recorded = db.recordRun({
        kind: 'diagnostics',
        templateVersion: 'v1.1.1',
        templateCommit: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
        profile: 'vm',
        status: 'fail',
        startedAt: '2026-12-16T10:00:00.000Z',
        finishedAt: '2026-12-16T10:00:01.000Z',
        durationMs: 1000,
        containers: { running: 12, total: 12 },
        diskRoot: { usedPercent: 51 },
        checks: [
          { check: 'docker_daemon', status: 'pass', durationMs: 12, errorCode: null },
          {
            check: 'immich_db',
            status: 'fail',
            durationMs: 44,
            // Malicious/raw secret error string must be sanitized to UNKNOWN_ERROR
            errorCode: `password=${SYNTHETIC_SECRET_SENTINELS[0]}`,
          },
        ],
      });

      const list = db.listRuns();
      assert.equal(list.length, 1);
      assert.equal(list[0]?.id, recorded.id);
      assert.equal(list[0]?.templateVersion, 'v1.1.1');
      assert.equal(list[0]?.profile, 'vm');
      assert.deepEqual(list[0]?.containers, { running: 12, total: 12 });
      assert.deepEqual(list[0]?.diskRoot, { usedPercent: 51 });
      assert.equal(list[0]?.checkCount, 2);

      const detail = db.getRunById(recorded.id);
      assert.ok(detail);
      assert.deepEqual(detail.containers, { running: 12, total: 12 });
      assert.deepEqual(detail.diskRoot, { usedPercent: 51 });
      assert.equal(detail.checks.length, 2);
      assert.equal(detail.checks[1]?.errorCode, 'UNKNOWN_ERROR');
    } finally {
      db.close();
    }

    // Verify raw SQLite binary file contains zero secret sentinels
    const rawDbBytes = readFileSync(dbPath);
    for (const secret of SYNTHETIC_SECRET_SENTINELS) {
      assert.equal(rawDbBytes.includes(Buffer.from(secret, 'utf8')), false);
    }

    fixture.cleanup();
  });

  it('upgrades a legacy runs table missing containers/diskRoot columns cleanly', () => {
    const fixture = createSyntheticFixture();
    const dbPath = path.join(fixture.rootDir, 'legacy', 'toolkit.db');
    mkdirSync(path.dirname(dbPath), { recursive: true });

    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        template_version TEXT NOT NULL,
        template_commit TEXT NOT NULL,
        profile TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL
      );
      INSERT INTO runs VALUES (
        'legacy-run-1', 'preflight', 'v1.1.0', '1c42839', 'vm', 'pass',
        '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:01.000Z', 100
      );
    `);
    legacy.close();

    const db = new RunLogDb(dbPath);
    try {
      const runs = db.listRuns();
      assert.equal(runs.length, 1);
      assert.equal(runs[0]?.id, 'legacy-run-1');
      assert.equal(runs[0]?.containers, null);
      assert.equal(runs[0]?.diskRoot, null);

      const newRun = db.recordRun({
        kind: 'diagnostics',
        templateVersion: 'v1.1.1',
        templateCommit: '37a5007',
        profile: 'vm',
        status: 'pass',
        startedAt: '2026-12-16T01:00:00.000Z',
        finishedAt: '2026-12-16T01:00:01.000Z',
        durationMs: 250,
        containers: { running: 11, total: 12 },
        diskRoot: { usedPercent: 52 },
        checks: [{ check: 'containers', status: 'pass', durationMs: 0, errorCode: null }],
      });
      assert.deepEqual(newRun.containers, { running: 11, total: 12 });
      assert.deepEqual(newRun.diskRoot, { usedPercent: 52 });
    } finally {
      db.close();
      fixture.cleanup();
    }
  });
});
