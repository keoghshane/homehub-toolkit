import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  PhotoMigrationLock,
  PhotoMigrationOverlapError,
  migratePhotoLibrary,
  scanPhotoLibrary,
} from '../src/photo-migration.js';

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

describe('photo-migration.ts', () => {
  it('scans media files read-only, ignores system junk, detects SHA-256 duplicates, and hides private names from checks', async () => {
    const root = makeTempDir('hht-photo-scan-');
    try {
      mkdirSync(path.join(root, '2026', 'vacation'), { recursive: true });
      writeFileSync(path.join(root, '2026', 'vacation', 'private_beach_photo.jpg'), Buffer.from('SAME_IMAGE_BYTES'));
      writeFileSync(path.join(root, 'duplicate_copy.JPG'), Buffer.from('SAME_IMAGE_BYTES'));
      writeFileSync(path.join(root, 'clip.mp4'), Buffer.from('VIDEO_DATA_12345'));
      writeFileSync(path.join(root, '.DS_Store'), Buffer.from('junk'));
      writeFileSync(path.join(root, 'notes.txt'), Buffer.from('not media'));

      const res = await scanPhotoLibrary({ sourceDir: root, computeHashes: true });
      assert.equal(res.kind, 'photo_migration');
      assert.equal(res.mode, 'scan');
      assert.equal(res.originalsPreserved, true);
      assert.equal(res.mediaFiles, 3);
      assert.equal(res.ignoredFiles, 2);
      assert.equal(res.duplicateGroups, 1);
      assert.equal(res.duplicateFiles, 1);
      assert.equal(res.status, 'warn');
      assert.equal(res.checks.find((c) => c.check === 'photos.duplicates')?.errorCode, 'DUPLICATES_DETECTED');
      assert.equal(JSON.stringify(res).includes('private_beach_photo'), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails cleanly on missing sourceDir or overlapping destination directory', async () => {
    const src = makeTempDir('hht-photo-overlap-');
    try {
      const missingRes = await scanPhotoLibrary({ sourceDir: path.join(src, 'does-not-exist') });
      assert.equal(missingRes.status, 'fail');
      assert.equal(missingRes.checks[0]?.errorCode, 'SOURCE_DIR_MISSING');

      const overlapRes = await migratePhotoLibrary({
        sourceDir: src,
        destDir: path.join(src, 'nested-dest'),
        lock: new PhotoMigrationLock(),
      });
      assert.equal(overlapRes.status, 'fail');
      assert.equal(overlapRes.checks[0]?.errorCode, 'DEST_OVERLAPS_SOURCE');
    } finally {
      rmSync(src, { recursive: true, force: true });
    }
  });

  it('copies media preserving originals, confirms SHA-256 parity, skips identical files, and flags conflicts', async () => {
    const src = makeTempDir('hht-photo-src-');
    const dst = makeTempDir('hht-photo-dst-');
    try {
      mkdirSync(path.join(src, 'trip'), { recursive: true });
      writeFileSync(path.join(src, 'trip', 'a.jpg'), Buffer.from('PHOTO_A'));
      writeFileSync(path.join(src, 'trip', 'b.png'), Buffer.from('PHOTO_B'));

      // Pre-seed identical file and conflicting file
      mkdirSync(path.join(dst, 'trip'), { recursive: true });
      writeFileSync(path.join(dst, 'trip', 'a.jpg'), Buffer.from('PHOTO_A'));
      writeFileSync(path.join(dst, 'trip', 'b.png'), Buffer.from('DIFFERENT_B'));
      writeFileSync(path.join(src, 'c.heic'), Buffer.from('PHOTO_C'));

      const res = await migratePhotoLibrary({
        sourceDir: src,
        destDir: dst,
        layout: 'preserve',
        lock: new PhotoMigrationLock(),
      });

      assert.equal(res.originalsPreserved, true);
      assert.equal(res.totalMediaFiles, 3);
      assert.equal(res.copiedFiles, 1);
      assert.equal(res.alreadyPresentFiles, 1);
      assert.equal(res.conflictFiles, 1);
      assert.equal(res.failedFiles, 0);
      assert.equal(res.integrityMismatchFiles, 0);
      assert.equal(res.status, 'warn');
      assert.equal(readFileSync(path.join(src, 'c.heic'), 'utf8'), 'PHOTO_C');
      assert.equal(readFileSync(path.join(dst, 'c.heic'), 'utf8'), 'PHOTO_C');
      assert.equal(readFileSync(path.join(dst, 'trip', 'b.png'), 'utf8'), 'DIFFERENT_B');
    } finally {
      rmSync(src, { recursive: true, force: true });
      rmSync(dst, { recursive: true, force: true });
    }
  });

  it('prevents overlapping migrations via PhotoMigrationLock', async () => {
    const src = makeTempDir('hht-photo-lock-src-');
    const dst = makeTempDir('hht-photo-lock-dst-');
    const lock = new PhotoMigrationLock();
    try {
      lock.tryAcquire();
      await assert.rejects(
        () => migratePhotoLibrary({ sourceDir: src, destDir: dst, lock }),
        (err: unknown) => err instanceof PhotoMigrationOverlapError && err.errorCode === 'PHOTO_MIGRATION_ALREADY_RUNNING',
      );
      lock.release();
      assert.equal(lock.isLocked(), false);
    } finally {
      rmSync(src, { recursive: true, force: true });
      rmSync(dst, { recursive: true, force: true });
    }
  });

  it('rejects symlink traversal outside sourceDir and symlinked overlapping destDir', async () => {
    const root = makeTempDir('hht-photo-symlink-');
    const src = path.join(root, 'source');
    const outside = path.join(root, 'outside');
    const symlinkToNested = path.join(root, 'link-to-nested');
    try {
      mkdirSync(path.join(src, 'nested'), { recursive: true });
      mkdirSync(outside, { recursive: true });
      writeFileSync(path.join(outside, 'secret.jpg'), Buffer.from('OUTSIDE_SECRET'));
      writeFileSync(path.join(src, 'valid.jpg'), Buffer.from('INSIDE_VALID'));
      symlinkSync(path.join(outside, 'secret.jpg'), path.join(src, 'escape.jpg'));
      symlinkSync(outside, path.join(src, 'outside-dir-link'));
      symlinkSync(path.join(src, 'nested'), symlinkToNested);

      const scanRes = await scanPhotoLibrary({ sourceDir: src });
      assert.equal(scanRes.mediaFiles, 1);

      const overlapRes = await migratePhotoLibrary({
        sourceDir: src,
        destDir: symlinkToNested,
        lock: new PhotoMigrationLock(),
      });
      assert.equal(overlapRes.status, 'fail');
      assert.equal(overlapRes.checks[0]?.errorCode, 'DEST_OVERLAPS_SOURCE');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
