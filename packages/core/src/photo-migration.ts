import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  aggregateRunStatus,
  normalizeCheck,
  type NormalizedCheck,
  type RunStatus,
} from './types.js';

export type PhotoLayout = 'preserve' | 'by-year-month';

export const SUPPORTED_PHOTO_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.heic',
  '.heif',
  '.webp',
  '.gif',
  '.tif',
  '.tiff',
  '.raw',
  '.dng',
  '.cr2',
  '.nef',
  '.arw',
  '.mp4',
  '.mov',
  '.m4v',
  '.avi',
  '.mkv',
]);

const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', '@eaDir', '.Spotlight-V100', '.Trashes']);
const DEFAULT_MAX_FILES = 10_000;
const DEFAULT_MAX_HASH_BYTES = 250 * 1024 * 1024; // 250 MiB per file cap for SHA-256

export class PhotoMigrationOverlapError extends Error {
  public readonly errorCode = 'PHOTO_MIGRATION_ALREADY_RUNNING';

  constructor() {
    super('A photo migration is already in progress');
    this.name = 'PhotoMigrationOverlapError';
  }
}

export class PhotoMigrationLock {
  private locked = false;

  public tryAcquire(): boolean {
    if (this.locked) {
      return false;
    }
    this.locked = true;
    return true;
  }

  public release(): void {
    this.locked = false;
  }

  public isLocked(): boolean {
    return this.locked;
  }
}

export const defaultPhotoMigrationLock = new PhotoMigrationLock();

export interface PhotoScanOptions {
  sourceDir: string;
  computeHashes?: boolean;
  maxFiles?: number;
  maxHashBytes?: number;
}

export interface PhotoMigrateOptions extends PhotoScanOptions {
  destDir: string;
  layout?: PhotoLayout;
  lock?: PhotoMigrationLock;
}

export interface PhotoExtensionCount {
  ext: string;
  count: number;
  bytes: number;
}

export interface PhotoScanResult {
  kind: 'photo_migration';
  mode: 'scan';
  originalsPreserved: true;
  totalFilesScanned: number;
  mediaFiles: number;
  ignoredFiles: number;
  unreadableFiles: number;
  totalBytes: number;
  duplicateGroups: number;
  duplicateFiles: number;
  extensionBreakdown: PhotoExtensionCount[];
  truncated: boolean;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: NormalizedCheck[];
}

export interface PhotoMigrateResult {
  kind: 'photo_migration';
  mode: 'migrate';
  layout: PhotoLayout;
  originalsPreserved: true;
  totalMediaFiles: number;
  copiedFiles: number;
  alreadyPresentFiles: number;
  conflictFiles: number;
  failedFiles: number;
  copiedBytes: number;
  integrityMismatchFiles: number;
  truncated: boolean;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: NormalizedCheck[];
}

interface DiscoveredMediaFile {
  fullPath: string;
  relativePath: string;
  ext: string;
  sizeBytes: number;
  mtimeMs: number;
}

function isInsideOrEqual(parentDir: string, candidatePath: string): boolean {
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return resolvedCandidate === resolvedParent || resolvedCandidate.startsWith(resolvedParent + path.sep);
}

/**
 * Resolves symlinks for an existing path, or for a not-yet-created path by
 * canonicalizing its closest existing ancestor and re-appending remaining segments.
 */
async function canonicalizePath(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = resolved;

  while (true) {
    try {
      const real = await realpath(cursor);
      return missingSegments.length > 0 ? path.join(real, ...missingSegments.reverse()) : real;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      missingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function collectMediaFiles(
  rootDir: string,
  maxFiles: number,
): Promise<{
  files: DiscoveredMediaFile[];
  totalFilesScanned: number;
  ignoredFiles: number;
  unreadableFiles: number;
  truncated: boolean;
}> {
  const files: DiscoveredMediaFile[] = [];
  let totalFilesScanned = 0;
  let ignoredFiles = 0;
  let unreadableFiles = 0;
  let truncated = false;

  const stack: string[] = [rootDir];
  while (stack.length > 0 && !truncated) {
    const currentDir = stack.pop();
    if (!currentDir) {
      continue;
    }

    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      unreadableFiles += 1;
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (IGNORED_NAMES.has(entry.name) || entry.name.startsWith('._')) {
        ignoredFiles += 1;
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        ignoredFiles += 1;
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        ignoredFiles += 1;
        continue;
      }

      totalFilesScanned += 1;
      if (totalFilesScanned > maxFiles) {
        truncated = true;
        totalFilesScanned = maxFiles;
        break;
      }

      const ext = path.extname(entry.name).toLowerCase();
      if (!SUPPORTED_PHOTO_EXTENSIONS.has(ext)) {
        ignoredFiles += 1;
        continue;
      }

      try {
        const realFile = await realpath(fullPath);
        if (!isInsideOrEqual(rootDir, realFile)) {
          ignoredFiles += 1;
          continue;
        }
        const st = await stat(realFile);
        files.push({
          fullPath: realFile,
          relativePath: path.relative(rootDir, fullPath),
          ext,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
        });
      } catch {
        unreadableFiles += 1;
      }
    }
  }

  return { files, totalFilesScanned, ignoredFiles, unreadableFiles, truncated };
}

function buildExtensionBreakdown(files: readonly DiscoveredMediaFile[]): PhotoExtensionCount[] {
  const byExt = new Map<string, { count: number; bytes: number }>();
  for (const file of files) {
    const existing = byExt.get(file.ext) ?? { count: 0, bytes: 0 };
    existing.count += 1;
    existing.bytes += file.sizeBytes;
    byExt.set(file.ext, existing);
  }
  return [...byExt.entries()]
    .map(([ext, stats]) => ({ ext, count: stats.count, bytes: stats.bytes }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.ext.localeCompare(b.ext)));
}

/**
 * Read-only scan of a source photo/video library directory.
 * Never mutates, moves, or deletes files; never returns raw private filenames in normalized checks.
 */
export async function scanPhotoLibrary(options: PhotoScanOptions): Promise<PhotoScanResult> {
  const startedAtDate = new Date();
  const startMs = startedAtDate.getTime();
  const maxFiles =
    typeof options.maxFiles === 'number' && Number.isInteger(options.maxFiles) && options.maxFiles > 0
      ? Math.min(options.maxFiles, 100_000)
      : DEFAULT_MAX_FILES;
  const maxHashBytes =
    typeof options.maxHashBytes === 'number' && Number.isFinite(options.maxHashBytes) && options.maxHashBytes > 0
      ? options.maxHashBytes
      : DEFAULT_MAX_HASH_BYTES;
  const computeHashes = options.computeHashes !== false;

  const checks: NormalizedCheck[] = [];
  const sourceDir = await canonicalizePath(options.sourceDir);

  let sourceOk = false;
  try {
    const st = await stat(sourceDir);
    sourceOk = st.isDirectory();
  } catch {
    sourceOk = false;
  }

  if (!sourceOk) {
    checks.push(
      normalizeCheck({
        check: 'photos.source_dir',
        status: 'fail',
        durationMs: Date.now() - startMs,
        errorCode: 'SOURCE_DIR_MISSING',
      }),
    );
    const finishedAtDate = new Date();
    return {
      kind: 'photo_migration',
      mode: 'scan',
      originalsPreserved: true,
      totalFilesScanned: 0,
      mediaFiles: 0,
      ignoredFiles: 0,
      unreadableFiles: 0,
      totalBytes: 0,
      duplicateGroups: 0,
      duplicateFiles: 0,
      extensionBreakdown: [],
      truncated: false,
      status: aggregateRunStatus(checks),
      startedAt: startedAtDate.toISOString(),
      finishedAt: finishedAtDate.toISOString(),
      durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
      checks,
    };
  }

  checks.push(
    normalizeCheck({
      check: 'photos.source_dir',
      status: 'pass',
      durationMs: 0,
      errorCode: null,
    }),
  );

  const walkStart = Date.now();
  const walk = await collectMediaFiles(sourceDir, maxFiles);
  const totalBytes = walk.files.reduce((sum, f) => sum + f.sizeBytes, 0);

  checks.push(
    normalizeCheck({
      check: 'photos.inventory',
      status: walk.unreadableFiles > 0 || walk.truncated ? 'warn' : 'pass',
      durationMs: Date.now() - walkStart,
      errorCode: walk.truncated
        ? 'SCAN_LIMIT_REACHED'
        : walk.unreadableFiles > 0
          ? 'SOME_FILES_UNREADABLE'
          : null,
    }),
  );

  let duplicateGroups = 0;
  let duplicateFiles = 0;
  if (computeHashes) {
    const hashStart = Date.now();
    const bySize = new Map<number, DiscoveredMediaFile[]>();
    for (const file of walk.files) {
      if (file.sizeBytes <= 0 || file.sizeBytes > maxHashBytes) {
        continue;
      }
      const list = bySize.get(file.sizeBytes) ?? [];
      list.push(file);
      bySize.set(file.sizeBytes, list);
    }

    let hashErrors = 0;
    for (const group of bySize.values()) {
      if (group.length < 2) {
        continue;
      }
      const byHash = new Map<string, number>();
      for (const file of group) {
        try {
          const digest = await sha256File(file.fullPath);
          byHash.set(digest, (byHash.get(digest) ?? 0) + 1);
        } catch {
          hashErrors += 1;
        }
      }
      for (const count of byHash.values()) {
        if (count > 1) {
          duplicateGroups += 1;
          duplicateFiles += count - 1;
        }
      }
    }

    checks.push(
      normalizeCheck({
        check: 'photos.duplicates',
        status: hashErrors > 0 || duplicateFiles > 0 ? 'warn' : 'pass',
        durationMs: Date.now() - hashStart,
        errorCode: hashErrors > 0 ? 'HASH_READ_ERROR' : duplicateFiles > 0 ? 'DUPLICATES_DETECTED' : null,
      }),
    );
  } else {
    checks.push(
      normalizeCheck({
        check: 'photos.duplicates',
        status: 'skip',
        durationMs: 0,
        errorCode: null,
      }),
    );
  }

  const finishedAtDate = new Date();
  return {
    kind: 'photo_migration',
    mode: 'scan',
    originalsPreserved: true,
    totalFilesScanned: walk.totalFilesScanned,
    mediaFiles: walk.files.length,
    ignoredFiles: walk.ignoredFiles,
    unreadableFiles: walk.unreadableFiles,
    totalBytes,
    duplicateGroups,
    duplicateFiles,
    extensionBreakdown: buildExtensionBreakdown(walk.files),
    truncated: walk.truncated,
    status: aggregateRunStatus(checks),
    startedAt: startedAtDate.toISOString(),
    finishedAt: finishedAtDate.toISOString(),
    durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
    checks,
  };
}

function resolveDestinationPath(destDir: string, file: DiscoveredMediaFile, layout: PhotoLayout): string {
  if (layout === 'by-year-month') {
    const dt = new Date(file.mtimeMs);
    const year = String(dt.getUTCFullYear());
    const month = String(dt.getUTCMonth() + 1).padStart(2, '0');
    return path.join(destDir, year, month, path.basename(file.relativePath));
  }
  return path.join(destDir, file.relativePath);
}

/**
 * Safely copies media files from sourceDir to destDir while preserving originals untouched.
 * Never overwrites conflicting destination files; confirms byte-for-byte SHA-256 parity after copy.
 */
export async function migratePhotoLibrary(options: PhotoMigrateOptions): Promise<PhotoMigrateResult> {
  const lock = options.lock ?? defaultPhotoMigrationLock;
  if (!lock.tryAcquire()) {
    throw new PhotoMigrationOverlapError();
  }

  const startedAtDate = new Date();
  const startMs = startedAtDate.getTime();
  const layout: PhotoLayout = options.layout === 'by-year-month' ? 'by-year-month' : 'preserve';
  const maxFiles =
    typeof options.maxFiles === 'number' && Number.isInteger(options.maxFiles) && options.maxFiles > 0
      ? Math.min(options.maxFiles, 100_000)
      : DEFAULT_MAX_FILES;

  try {
    const checks: NormalizedCheck[] = [];
    const sourceDir = await canonicalizePath(options.sourceDir);
    const destDir = await canonicalizePath(options.destDir);

    let sourceOk = false;
    try {
      const st = await stat(sourceDir);
      sourceOk = st.isDirectory();
    } catch {
      sourceOk = false;
    }

    if (!sourceOk) {
      checks.push(
        normalizeCheck({
          check: 'photos.source_dir',
          status: 'fail',
          durationMs: 0,
          errorCode: 'SOURCE_DIR_MISSING',
        }),
      );
      const finishedAtDate = new Date();
      return {
        kind: 'photo_migration',
        mode: 'migrate',
        layout,
        originalsPreserved: true,
        totalMediaFiles: 0,
        copiedFiles: 0,
        alreadyPresentFiles: 0,
        conflictFiles: 0,
        failedFiles: 0,
        copiedBytes: 0,
        integrityMismatchFiles: 0,
        truncated: false,
        status: aggregateRunStatus(checks),
        startedAt: startedAtDate.toISOString(),
        finishedAt: finishedAtDate.toISOString(),
        durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
        checks,
      };
    }

    if (isInsideOrEqual(sourceDir, destDir) || isInsideOrEqual(destDir, sourceDir)) {
      checks.push(
        normalizeCheck({
          check: 'photos.dest_dir',
          status: 'fail',
          durationMs: 0,
          errorCode: 'DEST_OVERLAPS_SOURCE',
        }),
      );
      const finishedAtDate = new Date();
      return {
        kind: 'photo_migration',
        mode: 'migrate',
        layout,
        originalsPreserved: true,
        totalMediaFiles: 0,
        copiedFiles: 0,
        alreadyPresentFiles: 0,
        conflictFiles: 0,
        failedFiles: 0,
        copiedBytes: 0,
        integrityMismatchFiles: 0,
        truncated: false,
        status: aggregateRunStatus(checks),
        startedAt: startedAtDate.toISOString(),
        finishedAt: finishedAtDate.toISOString(),
        durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
        checks,
      };
    }

    checks.push(normalizeCheck({ check: 'photos.source_dir', status: 'pass', durationMs: 0, errorCode: null }));
    try {
      await mkdir(destDir, { recursive: true });
      checks.push(normalizeCheck({ check: 'photos.dest_dir', status: 'pass', durationMs: 0, errorCode: null }));
    } catch {
      checks.push(
        normalizeCheck({
          check: 'photos.dest_dir',
          status: 'fail',
          durationMs: 0,
          errorCode: 'DEST_NOT_WRITABLE',
        }),
      );
      const finishedAtDate = new Date();
      return {
        kind: 'photo_migration',
        mode: 'migrate',
        layout,
        originalsPreserved: true,
        totalMediaFiles: 0,
        copiedFiles: 0,
        alreadyPresentFiles: 0,
        conflictFiles: 0,
        failedFiles: 0,
        copiedBytes: 0,
        integrityMismatchFiles: 0,
        truncated: false,
        status: aggregateRunStatus(checks),
        startedAt: startedAtDate.toISOString(),
        finishedAt: finishedAtDate.toISOString(),
        durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
        checks,
      };
    }

    const walk = await collectMediaFiles(sourceDir, maxFiles);
    const copyStart = Date.now();
    let copiedFiles = 0;
    let alreadyPresentFiles = 0;
    let conflictFiles = 0;
    let failedFiles = 0;
    let copiedBytes = 0;
    let integrityMismatchFiles = 0;

    for (const file of walk.files) {
      const targetPath = resolveDestinationPath(destDir, file, layout);
      if (!isInsideOrEqual(destDir, targetPath)) {
        failedFiles += 1;
        continue;
      }

      try {
        await mkdir(path.dirname(targetPath), { recursive: true });
        let destExists = false;
        try {
          const destSt = await stat(targetPath);
          destExists = destSt.isFile();
        } catch {
          destExists = false;
        }

        const srcHash = await sha256File(file.fullPath);
        if (destExists) {
          const destHash = await sha256File(targetPath);
          if (srcHash === destHash) {
            alreadyPresentFiles += 1;
          } else {
            conflictFiles += 1;
          }
          continue;
        }

        await copyFile(file.fullPath, targetPath, constants.COPYFILE_EXCL);
        const copiedHash = await sha256File(targetPath);
        if (copiedHash !== srcHash) {
          integrityMismatchFiles += 1;
        } else {
          copiedFiles += 1;
          copiedBytes += file.sizeBytes;
        }
      } catch {
        failedFiles += 1;
      }
    }

    checks.push(
      normalizeCheck({
        check: 'photos.transfer',
        status: failedFiles > 0 ? 'fail' : conflictFiles > 0 || walk.truncated ? 'warn' : 'pass',
        durationMs: Date.now() - copyStart,
        errorCode:
          failedFiles > 0
            ? 'TRANSFER_ERRORS'
            : conflictFiles > 0
              ? 'DEST_CONFLICTS_FOUND'
              : walk.truncated
                ? 'SCAN_LIMIT_REACHED'
                : null,
      }),
    );

    checks.push(
      normalizeCheck({
        check: 'photos.integrity',
        status: integrityMismatchFiles > 0 ? 'fail' : 'pass',
        durationMs: 0,
        errorCode: integrityMismatchFiles > 0 ? 'SHA256_MISMATCH' : null,
      }),
    );

    const finishedAtDate = new Date();
    return {
      kind: 'photo_migration',
      mode: 'migrate',
      layout,
      originalsPreserved: true,
      totalMediaFiles: walk.files.length,
      copiedFiles,
      alreadyPresentFiles,
      conflictFiles,
      failedFiles,
      copiedBytes,
      integrityMismatchFiles,
      truncated: walk.truncated,
      status: aggregateRunStatus(checks),
      startedAt: startedAtDate.toISOString(),
      finishedAt: finishedAtDate.toISOString(),
      durationMs: Math.max(0, finishedAtDate.getTime() - startMs),
      checks,
    };
  } finally {
    lock.release();
  }
}
