import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

export interface SyntheticFixture {
  rootDir: string;
  templateDir: string;
  dataDir: string;
  dbDumpsDir: string;
  cleanup: () => void;
}

export const SYNTHETIC_SECRET_SENTINELS = [
  'SYNTHETIC_SECRET_IMMICH_9918273',
  'SYNTHETIC_SECRET_PAPERLESS_8827162',
  'SYNTHETIC_SECRET_KEY_7736151',
  'SYNTHETIC_SECRET_ADMIN_6645140',
  'SYNTHETIC_SECRET_MEALIE_5554139',
  'CHANGE_ME_SENTINEL_SECRET_4463128',
  'RAW_SUBPROCESS_SECRET_LEAK_3372117',
] as const;

export function buildValidSyntheticEnv(overrides: Record<string, string> = {}): string {
  const base: Record<string, string> = {
    HUB_DOMAIN: 'hub.synthetic.example',
    TZ: 'UTC',
    IMMICH_DB_PASSWORD: `"${SYNTHETIC_SECRET_SENTINELS[0]}#hash=eq"`,
    PAPERLESS_DB_PASSWORD: `'${SYNTHETIC_SECRET_SENTINELS[1]}=val#1'`,
    PAPERLESS_SECRET_KEY: SYNTHETIC_SECRET_SENTINELS[2],
    PAPERLESS_ADMIN_PASSWORD: SYNTHETIC_SECRET_SENTINELS[3],
    MEALIE_DB_PASSWORD: SYNTHETIC_SECRET_SENTINELS[4],
    PAPERLESS_URL: 'https://hub.synthetic.example:8443',
    MEALIE_BASE_URL: 'https://hub.synthetic.example:9443',
  };
  const merged = { ...base, ...overrides };
  return Object.entries(merged)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n') + '\n';
}

export function createSyntheticFixture(options?: {
  tag?: string;
  includeComposeVm?: boolean;
  envContent?: string;
  healthcheckScript?: string;
}): SyntheticFixture {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), 'homehub-toolkit-test-'));
  const templateDir = path.join(rootDir, 'template');
  const dataDir = path.join(rootDir, 'data');
  const dbDumpsDir = path.join(dataDir, 'db-dumps');

  mkdirSync(path.join(templateDir, 'scripts'), { recursive: true });
  mkdirSync(dbDumpsDir, { recursive: true });

  writeFileSync(path.join(templateDir, 'compose.yaml'), 'services: {}\n', 'utf8');
  if (options?.includeComposeVm !== false) {
    writeFileSync(path.join(templateDir, 'compose.vm.yaml'), 'services: {}\n', 'utf8');
  }

  const scriptBody =
    options?.healthcheckScript ??
    [
      '#!/usr/bin/env bash',
      'echo "[PASS] docker_daemon (12ms)"',
      'echo "[PASS] postgres_ready (8ms)"',
      'if [[ "$*" == *"--skip-smart"* ]]; then',
      '  echo "[SKIP] smart_health"',
      'else',
      '  echo "[PASS] smart_health (15ms)"',
      'fi',
      'exit 0',
    ].join('\n') + '\n';

  const scriptPath = path.join(templateDir, 'scripts', 'healthcheck.sh');
  writeFileSync(scriptPath, scriptBody, 'utf8');
  chmodSync(scriptPath, 0o755);

  const envContent = options?.envContent ?? buildValidSyntheticEnv({ HUB_DATA_DIR: dataDir });
  writeFileSync(path.join(templateDir, '.env'), envContent, 'utf8');

  // Initialize synthetic git repo with deterministic commit and tag
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Synthetic Test',
    GIT_AUTHOR_EMAIL: 'synthetic@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic Test',
    GIT_COMMITTER_EMAIL: 'synthetic@example.invalid',
  };
  execFileSync('git', ['init', '-q'], { cwd: templateDir, env: gitEnv });
  execFileSync('git', ['add', 'compose.yaml', 'scripts/healthcheck.sh'], { cwd: templateDir, env: gitEnv });
  if (options?.includeComposeVm !== false) {
    execFileSync('git', ['add', 'compose.vm.yaml'], { cwd: templateDir, env: gitEnv });
  }
  execFileSync('git', ['commit', '-q', '-m', 'Synthetic template fixture'], { cwd: templateDir, env: gitEnv });
  const tag = options?.tag ?? 'v1.1.0';
  if (tag.length > 0) {
    execFileSync('git', ['tag', tag], { cwd: templateDir, env: gitEnv });
  }

  return {
    rootDir,
    templateDir,
    dataDir,
    dbDumpsDir,
    cleanup: () => {
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

export function writeGzipDump(
  dbDumpsDir: string,
  filename: string,
  options?: { corrupt?: boolean; empty?: boolean; ageHours?: number },
): string {
  const fullPath = path.join(dbDumpsDir, filename);
  if (options?.empty) {
    writeFileSync(fullPath, Buffer.alloc(0));
  } else if (options?.corrupt) {
    writeFileSync(fullPath, Buffer.from('NOT_A_VALID_GZIP_STREAM_CORRUPTED_BYTES', 'utf8'));
  } else {
    const payload = gzipSync(Buffer.from('-- synthetic sql dump\nSELECT 1;\n', 'utf8'));
    writeFileSync(fullPath, payload);
  }

  if (typeof options?.ageHours === 'number') {
    const targetTime = new Date(Date.now() - options.ageHours * 60 * 60 * 1000);
    utimesSync(fullPath, targetTime, targetTime);
  }
  return fullPath;
}
