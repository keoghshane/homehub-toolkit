import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BACKUP_VALIDATION_LEVEL, inspectBackups } from '../src/backup.js';
import { createSyntheticFixture, writeGzipDump } from './helpers.js';

describe('backup.ts (Levels 1 & 2 archive inspector)', () => {
  it('passes when latest immich and paperless backups are fresh, non-empty, and valid gzip archives', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.0' });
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
      assert.match(result.validationScope, /Levels 3-4/i);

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
    const fixture = createSyntheticFixture({ tag: 'v1.1.0' });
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
    const fixture = createSyntheticFixture({ tag: 'v1.1.0' });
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

  it('detects empty 0-byte archive files', async () => {
    const fixture = createSyntheticFixture({ tag: 'v1.1.0' });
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
