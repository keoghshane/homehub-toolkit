import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  RESTORE_DRILL_VALIDATION_LEVEL,
  RestoreDrillLock,
  RestoreDrillOverlapError,
  extractComposePostgresMatches,
  extractPostgresImagesFromCompose,
  parseDockerContainerImages,
  parseDockerImageList,
  resolvePostgresTmpfsMount,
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

  it('matches broadened Compose service names and @sha256 digests', () => {
    const compose = [
      'services:',
      '  immich-database:',
      '    image: ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0@sha256:abcdef0123456789',
      '  paperless-postgres:',
      '    image: postgres:16@sha256:1234567890abcdef',
    ].join('\n');

    const matches = extractComposePostgresMatches(compose);
    assert.equal(
      matches.immich,
      'ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0@sha256:abcdef0123456789',
    );
    assert.equal(matches.paperless, 'postgres:16@sha256:1234567890abcdef');

    const noMatches = extractComposePostgresMatches('services:\n  web:\n    image: nginx:alpine\n');
    assert.deepEqual(noMatches, { immich: null, paperless: null });
  });

  it('parses docker ps and docker images output while filtering <none> and unsafe refs', () => {
    const psOutput = [
      'immich_server\tghcr.io/immich-app/immich-server:release',
      'immich_postgres\tghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0',
      'paperless_db\tpostgres:16',
      'bad_immich_db\tpostgres:16; rm -rf /',
      'dangling_paperless_db\t<none>:<none>',
      'paperless-webserver\tghcr.io/paperless-ngx/paperless-ngx:latest',
    ].join('\n');

    assert.deepEqual(parseDockerContainerImages(psOutput), {
      immich: 'ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0',
      paperless: 'postgres:16',
    });

    const imagesOutput = [
      '<none>:<none>',
      'alpine:latest',
      'postgres:16',
      'ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0',
      'postgres:15; echo pwned',
    ].join('\n');

    assert.deepEqual(parseDockerImageList(imagesOutput), {
      immich: 'ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0',
      paperless: 'postgres:16',
    });
  });

  it('falls back lazily to detectLocalPostgresImages when compose has no match or image is missing locally, and passes safe extraRoles from .env', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    const dbSecret = 'SUPER_SECRET_DB_PASSWORD_998877';
    try {
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-21.sql.gz', { ageHours: 1 });
      writeGzipDump(fixture.dbDumpsDir, 'paperless-db-2026-12-21.sql.gz', { ageHours: 1 });

      // Include file inside templateDir provides immich image; paperless intentionally omitted.
      // Traversal include outside templateDir must be ignored.
      writeFileSync(
        path.join(fixture.templateDir, 'compose.yaml'),
        [
          'include:',
          '  - ../outside-evil.yaml',
          '  - db-compose.yaml',
          'services:',
          '  web:',
          '    image: nginx:alpine',
        ].join('\n'),
      );
      writeFileSync(
        path.join(fixture.templateDir, 'db-compose.yaml'),
        [
          'services:',
          '  database:',
          '    image: ghcr.io/immich-app/postgres:missing-tag',
        ].join('\n'),
      );
      writeFileSync(
        path.join(fixture.templateDir, '.env'),
        [
          `IMMICH_DB_USERNAME=custom_immich_user`,
          `PAPERLESS_DB_USER=custom_paperless_user`,
          `IMMICH_DB_PASSWORD=${dbSecret}`,
        ].join('\n'),
      );

      let detectCalls = 0;
      const seenCalls: Array<{ target: string; image: string; extraRoles: readonly string[] }> = [];

      const res = await runRestoreDrill({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        lock: new RestoreDrillLock(),
        executor: {
          async checkDockerAvailable() {
            return { ok: true, durationMs: 1, errorCode: null };
          },
          async hasLocalImage(image) {
            return image !== 'ghcr.io/immich-app/postgres:missing-tag';
          },
          async detectLocalPostgresImages() {
            detectCalls += 1;
            return {
              immich: 'ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0',
              paperless: 'postgres:16',
            };
          },
          async restoreTargetDump(params) {
            seenCalls.push({
              target: params.target,
              image: params.image,
              extraRoles: params.extraRoles ?? [],
            });
            return { ok: true, tableCount: 10, durationMs: 5, errorCode: null };
          },
        },
      });

      assert.equal(res.status, 'pass');
      assert.equal(detectCalls, 1);
      assert.deepEqual(seenCalls, [
        {
          target: 'immich',
          image: 'ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0',
          extraRoles: ['custom_immich_user'],
        },
        {
          target: 'paperless',
          image: 'postgres:16',
          extraRoles: ['custom_paperless_user'],
        },
      ]);
      assert.equal(JSON.stringify(res).includes(dbSecret), false);
      assert.equal(JSON.stringify(res).includes('custom_immich_user'), false);
      assert.equal(JSON.stringify(res).includes('custom_paperless_user'), false);
    } finally {
      fixture.cleanup();
    }
  });

  it('selects the right tmpfs mount path for PostgreSQL <=17 vs 18+', () => {
    assert.equal(
      resolvePostgresTmpfsMount({
        image: 'ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0',
        env: ['PG_MAJOR=14', 'PGDATA=/var/lib/postgresql/data'],
        volumes: { '/var/lib/postgresql/data': {} },
      }),
      '/var/lib/postgresql/data',
    );
    assert.equal(
      resolvePostgresTmpfsMount({
        image: 'docker.io/library/postgres:18.7',
        env: ['PG_MAJOR=18', 'PGDATA=/var/lib/postgresql/18/docker'],
        volumes: { '/var/lib/postgresql': {} },
      }),
      '/var/lib/postgresql',
    );
    assert.equal(
      resolvePostgresTmpfsMount({
        image: 'docker.io/library/postgres:18.7',
        env: null,
        volumes: null,
      }),
      '/var/lib/postgresql',
    );
    assert.equal(
      resolvePostgresTmpfsMount({
        image: 'postgres:16-alpine',
        env: [],
        volumes: {},
      }),
      '/var/lib/postgresql/data',
    );
  });
});
