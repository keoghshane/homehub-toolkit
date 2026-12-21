import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  RESTORE_DRILL_VALIDATION_LEVEL,
  RestoreDrillLock,
  RestoreDrillOverlapError,
  extractPostgresImagesFromCompose,
  runRestoreDrill,
  type RestoreDrillExecutor,
} from '../src/restore-drill.js';
import { createSyntheticFixture, writeGzipDump } from './helpers.js';

const SQL_SECRET = 'RAW_SQL_DUMP_SECRET_445566';

function writeClusterDump(dir: string, filename: string): string {
  const fullPath = path.join(dir, filename);
  const content = `-- PostgreSQL database cluster dump\nCREATE TABLE secret_note (body text);\nINSERT INTO secret_note VALUES ('${SQL_SECRET}');\n`;
  writeFileSync(fullPath, gzipSync(Buffer.from(content, 'utf8')));
  return fullPath;
}

describe('restore-drill.ts (Level 3 ephemeral SQL restore drill)', () => {
  it('extracts valid Postgres image refs from compose.yaml and rejects unsafe/unresolved values', () => {
    const compose = [
      'services:',
      '  immich_postgres:',
      '    image: ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0',
      '  paperless_db:',
      '    image: "${PAPERLESS_DB_IMAGE:-postgres:16-alpine}"',
      '  other_service:',
      '    image: alpine:latest',
    ].join('\n');

    const extracted = extractPostgresImagesFromCompose(compose);
    assert.equal(extracted.immich, 'ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0');
    assert.equal(extracted.paperless, 'postgres:16-alpine');

    const malicious = [
      'services:',
      '  immich_postgres:',
      '    image: "postgres:16; rm -rf /"',
      '  paperless_db:',
      '    image: "${UNRESOLVED_VAR}"',
    ].join('\n');
    const fallback = extractPostgresImagesFromCompose(malicious);
    assert.equal(fallback.immich, 'postgres:16-alpine');
    assert.equal(fallback.paperless, 'postgres:16-alpine');
  });

  it('passes with pluggable executor and sets provesSqlRestore true while keeping provesApplicationRecovery false', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    try {
      writeClusterDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-21.sql.gz');
      writeGzipDump(fixture.dbDumpsDir, 'paperless-db-2026-12-21.sql.gz', { ageHours: 1 });

      const seenParams: Array<{ target: string; isClusterDump: boolean }> = [];
      const executor: RestoreDrillExecutor = {
        async checkDockerAvailable() {
          return { ok: true, durationMs: 5, errorCode: null };
        },
        async restoreTargetDump(params) {
          seenParams.push({ target: params.target, isClusterDump: params.isClusterDump });
          return { ok: true, tableCount: params.target === 'immich' ? 42 : 18, durationMs: 25, errorCode: null };
        },
      };

      const result = await runRestoreDrill({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        lock: new RestoreDrillLock(),
        executor,
      });

      assert.equal(result.status, 'pass');
      assert.equal(result.validationLevel, RESTORE_DRILL_VALIDATION_LEVEL);
      assert.equal(result.provesSqlRestore, true);
      assert.equal(result.provesApplicationRecovery, false);
      assert.deepEqual(seenParams, [
        { target: 'immich', isClusterDump: true },
        { target: 'paperless', isClusterDump: false },
      ]);
      assert.equal(result.targets.find((t) => t.target === 'immich')?.tableCount, 42);
      assert.equal(result.targets.find((t) => t.target === 'paperless')?.tableCount, 18);
      assert.equal(JSON.stringify(result).includes(SQL_SECRET), false);
    } finally {
      fixture.cleanup();
    }
  });

  it('handles Docker unavailability, permission denied, missing image, SQL failures, zero tables, and timeouts', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    try {
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-21.sql.gz', { ageHours: 1 });
      writeGzipDump(fixture.dbDumpsDir, 'paperless-db-2026-12-21.sql.gz', { ageHours: 1 });

      // Docker permission denied skips SQL checks
      const permRes = await runRestoreDrill({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        lock: new RestoreDrillLock(),
        executor: {
          async checkDockerAvailable() {
            return { ok: false, durationMs: 2, errorCode: 'DOCKER_PERMISSION_DENIED' };
          },
          async restoreTargetDump() {
            throw new Error('Should not be invoked when Docker is unavailable');
          },
        },
      });
      assert.equal(permRes.status, 'fail');
      assert.equal(permRes.provesSqlRestore, false);
      assert.equal(permRes.checks.find((c) => c.check === 'restore.docker')?.errorCode, 'DOCKER_PERMISSION_DENIED');
      assert.equal(permRes.checks.find((c) => c.check === 'restore.immich.sql')?.status, 'skip');

      // Various SQL executor error codes
      for (const errCode of [
        'DOCKER_IMAGE_MISSING',
        'SQL_RESTORE_FAILED',
        'ZERO_TABLES_RESTORED',
        'RESTORE_TIMEOUT',
      ] as const) {
        const res = await runRestoreDrill({
          templateDir: fixture.templateDir,
          dataDir: fixture.dataDir,
          lock: new RestoreDrillLock(),
          executor: {
            async checkDockerAvailable() {
              return { ok: true, durationMs: 1, errorCode: null };
            },
            async restoreTargetDump(params) {
              if (params.target === 'paperless') {
                return { ok: false, tableCount: errCode === 'ZERO_TABLES_RESTORED' ? 0 : null, durationMs: 5, errorCode: errCode };
              }
              return { ok: true, tableCount: 5, durationMs: 5, errorCode: null };
            },
          },
        });
        assert.equal(res.status, 'fail');
        assert.equal(res.provesSqlRestore, false);
        assert.equal(res.targets.find((t) => t.target === 'paperless')?.errorCode, errCode);
      }
    } finally {
      fixture.cleanup();
    }
  });

  it('handles missing, corrupt, and unreadable dump archives without invoking SQL restore on bad files', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    const unreadablePath = writeGzipDump(fixture.dbDumpsDir, 'paperless-db-2026-12-21.sql.gz', { ageHours: 1 });
    try {
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-21.sql.gz', { ageHours: 1, corrupt: true });
      chmodSync(unreadablePath, 0o000);

      let restoreCalled = false;
      try {
        const res = await runRestoreDrill({
          templateDir: fixture.templateDir,
          dataDir: fixture.dataDir,
          lock: new RestoreDrillLock(),
          executor: {
            async checkDockerAvailable() {
              return { ok: true, durationMs: 1, errorCode: null };
            },
            async restoreTargetDump() {
              restoreCalled = true;
              return { ok: true, tableCount: 1, durationMs: 1, errorCode: null };
            },
          },
        });
        assert.equal(restoreCalled, false);
        assert.equal(res.status, 'fail');
        assert.equal(res.targets.find((t) => t.target === 'immich')?.errorCode, 'ARCHIVE_CORRUPT');
        assert.equal(res.targets.find((t) => t.target === 'paperless')?.errorCode, 'ARCHIVE_UNREADABLE');
      } finally {
        chmodSync(unreadablePath, 0o640);
      }
    } finally {
      fixture.cleanup();
    }
  });

  it('prevents overlapping restore drills and releases lock on failure', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    const lock = new RestoreDrillLock();
    try {
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-21.sql.gz', { ageHours: 1 });
      writeGzipDump(fixture.dbDumpsDir, 'paperless-db-2026-12-21.sql.gz', { ageHours: 1 });

      const slowExecutor: RestoreDrillExecutor = {
        async checkDockerAvailable() {
          await new Promise((r) => setTimeout(r, 80));
          return { ok: false, durationMs: 80, errorCode: 'DOCKER_UNAVAILABLE' };
        },
        async restoreTargetDump() {
          return { ok: true, tableCount: 1, durationMs: 1, errorCode: null };
        },
      };

      const p1 = runRestoreDrill({ templateDir: fixture.templateDir, dataDir: fixture.dataDir, lock, executor: slowExecutor });
      await assert.rejects(
        () => runRestoreDrill({ templateDir: fixture.templateDir, dataDir: fixture.dataDir, lock, executor: slowExecutor }),
        (err: unknown) => err instanceof RestoreDrillOverlapError && err.errorCode === 'RESTORE_DRILL_ALREADY_RUNNING',
      );
      await p1;
      assert.equal(lock.isLocked(), false);
    } finally {
      fixture.cleanup();
    }
  });
});
