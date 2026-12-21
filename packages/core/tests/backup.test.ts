import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { describe, it } from 'node:test';
import { BACKUP_VALIDATION_LEVEL, classifyGzipError, inspectBackups } from '../src/backup.js';
import { createSyntheticFixture, writeGzipDump } from './helpers.js';

describe('backup.ts (Levels 1 & 2 archive inspector)', () => {
  it('passes when latest immich and paperless backups are fresh, non-empty, and valid gzip archives', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    try {
      // Older stale file + newer valid file to confirm latest selection
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-01.sql.gz', { ageHours: 120 });
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-16.sql.gz', { ageHours: 2 });
      writeGzipDump(fixture.dbDumpsDir, 'paperless-db-2026-12-16.sql.gz', { ageHours: 1 });

      const result = await inspectBackups({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        maxAgeHours: 24,
      });

      assert.equal(result.status, 'pass');
      assert.equal(result.validationLevel, BACKUP_VALIDATION_LEVEL);
      assert.equal(result.provesApplicationRecovery, false);
      assert.match(result.validationScope, /Archive validation ONLY/i);
      assert.match(result.validationScope, /Level 3/i);
      assert.match(result.validationScope, /Level 4/i);
      assert.equal(result.coverage.local.status, 'skip');
      assert.equal(result.coverage.local.errorCode, 'LOCAL_BACKUP_NOT_CONFIGURED');
      assert.equal(result.coverage.offsite.status, 'skip');
      assert.equal(result.coverage.offsite.errorCode, 'OFFSITE_BACKUP_NOT_CONFIGURED');
      assert.equal(result.coverage.offsite.remoteProbed, false);

      const immich = result.targets.find((t) => t.target === 'immich');
      const paperless = result.targets.find((t) => t.target === 'paperless');
      assert.equal(immich?.latestFile, 'immich-postgres-2026-12-16.sql.gz');
      assert.equal(immich?.level1Status, 'pass');
      assert.equal(immich?.level2Status, 'pass');
      assert.equal(paperless?.latestFile, 'paperless-db-2026-12-16.sql.gz');
      assert.equal(paperless?.level1Status, 'pass');
      assert.equal(paperless?.level2Status, 'pass');
    } finally {
      fixture.cleanup();
    }
  });

  it('detects missing and stale backups', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    try {
      // Immich is stale; paperless is missing
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-10.sql.gz', { ageHours: 72 });

      const result = await inspectBackups({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        maxAgeHours: 24,
      });

      assert.equal(result.status, 'fail');
      const immich = result.targets.find((t) => t.target === 'immich');
      const paperless = result.targets.find((t) => t.target === 'paperless');

      assert.equal(immich?.level1Status, 'fail');
      assert.equal(immich?.errorCode, 'BACKUP_STALE');
      assert.equal(paperless?.level1Status, 'fail');
      assert.equal(paperless?.level2Status, 'skip');
      assert.equal(paperless?.errorCode, 'BACKUP_MISSING');
    } finally {
      fixture.cleanup();
    }
  });

  it('detects corrupted .sql.gz archive via gzip -t without exposing raw stderr', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    try {
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-16.sql.gz', { ageHours: 1 });
      writeGzipDump(fixture.dbDumpsDir, 'paperless-db-2026-12-16.sql.gz', { ageHours: 1, corrupt: true });

      const result = await inspectBackups({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
        maxAgeHours: 24,
      });

      assert.equal(result.status, 'fail');
      const paperless = result.targets.find((t) => t.target === 'paperless');
      assert.equal(paperless?.level1Status, 'pass');
      assert.equal(paperless?.level2Status, 'fail');
      assert.equal(paperless?.errorCode, 'ARCHIVE_CORRUPT');

      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes('not in gzip format'), false);
    } finally {
      fixture.cleanup();
    }
  });

  it('distinguishes permission-denied archives as ARCHIVE_UNREADABLE without exposing raw stderr', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    const unreadablePath = writeGzipDump(fixture.dbDumpsDir, 'paperless-db-2026-12-16.sql.gz', { ageHours: 1 });
    try {
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-16.sql.gz', { ageHours: 1 });
      chmodSync(unreadablePath, 0o000);

      try {
        const result = await inspectBackups({
          templateDir: fixture.templateDir,
          dataDir: fixture.dataDir,
          maxAgeHours: 24,
        });

        assert.equal(result.status, 'fail');
        const immich = result.targets.find((t) => t.target === 'immich');
        const paperless = result.targets.find((t) => t.target === 'paperless');

        assert.equal(immich?.status, 'pass');
        assert.equal(paperless?.level1Status, 'pass');
        assert.equal(paperless?.level2Status, 'fail');
        assert.equal(paperless?.errorCode, 'ARCHIVE_UNREADABLE');

        const integrityCheck = result.checks.find((c) => c.check === 'backup.paperless.integrity');
        assert.equal(integrityCheck?.status, 'fail');
        assert.equal(integrityCheck?.errorCode, 'ARCHIVE_UNREADABLE');

        const serialized = JSON.stringify(result);
        assert.equal(serialized.includes('Permission denied'), false);
        assert.equal(serialized.includes('EACCES'), false);
      } finally {
        chmodSync(unreadablePath, 0o640);
      }
    } finally {
      fixture.cleanup();
    }
  });

  it('classifies gzip subprocess errors accurately across EACCES, EPERM, stderr, corrupt, timeout, and ENOENT', () => {
    assert.equal(classifyGzipError({ code: 'EACCES' }), 'ARCHIVE_UNREADABLE');
    assert.equal(classifyGzipError({ code: 'EPERM' }), 'ARCHIVE_UNREADABLE');
    assert.equal(
      classifyGzipError({ code: 1, stderr: 'gzip: /srv/hub/data/db-dumps/immich.sql.gz: Permission denied\n' }),
      'ARCHIVE_UNREADABLE',
    );
    assert.equal(
      classifyGzipError({ code: 1, stderr: Buffer.from('gzip: file: Permission denied\n') }),
      'ARCHIVE_UNREADABLE',
    );
    assert.equal(classifyGzipError({ code: 1, stderr: 'gzip: file: not in gzip format\n' }), 'ARCHIVE_CORRUPT');
    assert.equal(
      classifyGzipError({ code: 1, stderr: 'gzip: file: invalid compressed data--crc error\n' }),
      'ARCHIVE_CORRUPT',
    );
    assert.equal(classifyGzipError({ killed: true }), 'GZIP_TIMEOUT');
    assert.equal(classifyGzipError({ code: 'ENOENT' }), 'GZIP_NOT_FOUND');
  });

  it('detects empty 0-byte archive files', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.1' });
    try {
      writeGzipDump(fixture.dbDumpsDir, 'immich-postgres-2026-12-16.sql.gz', { empty: true, ageHours: 1 });
      writeGzipDump(fixture.dbDumpsDir, 'paperless-db-2026-12-16.sql.gz', { ageHours: 1 });

      const result = await inspectBackups({
        templateDir: fixture.templateDir,
        dataDir: fixture.dataDir,
      });

      assert.equal(result.status, 'fail');
      assert.equal(result.checks.find((c) => c.check === 'backup.immich.size')?.errorCode, 'BACKUP_EMPTY');
      assert.equal(result.checks.find((c) => c.check === 'backup.immich.integrity')?.errorCode, 'ARCHIVE_CORRUPT');
    } finally {
      fixture.cleanup();
    }
  });
});
