import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  COMPATIBLE_TEMPLATE_VERSION,
  minimalSafeSubprocessEnv,
  sanitizeTemplateCommit,
  sanitizeTemplateVersion,
  type TemplateGitInfo,
} from './types.js';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 5_000;

async function runReadOnlyGit(templateDir: string, args: readonly string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', templateDir, ...args], {
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      env: minimalSafeSubprocessEnv(),
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

/**
 * Reads template git tag and commit strictly read-only.
 * Never returns raw error messages or subprocess stderr.
 */
export async function readTemplateGitInfo(templateDir: string): Promise<TemplateGitInfo> {
  const commitRaw = await runReadOnlyGit(templateDir, ['rev-parse', 'HEAD']);
  if (!commitRaw) {
    return {
      templateVersion: 'unknown',
      templateCommit: 'unknown',
      isGitRepo: false,
      isCompatibleTag: false,
    };
  }

  const exactTag = await runReadOnlyGit(templateDir, ['describe', '--tags', '--exact-match']);
  const fallbackTag = exactTag ?? (await runReadOnlyGit(templateDir, ['describe', '--tags', '--abbrev=0']));

  const templateCommit = sanitizeTemplateCommit(commitRaw);
  const templateVersion = sanitizeTemplateVersion(fallbackTag);

  return {
    templateVersion,
    templateCommit,
    isGitRepo: true,
    isCompatibleTag: templateVersion === COMPATIBLE_TEMPLATE_VERSION,
  };
}
