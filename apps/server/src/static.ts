import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply } from 'fastify';

const HTML_MIME = 'text/html; charset=utf-8';

const ALLOWED_MIME_TYPES: Record<string, string> = {
  '.html': HTML_MIME,
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function isInsideRoot(rootDir: string, candidate: string): boolean {
  return candidate === rootDir || candidate.startsWith(rootDir + path.sep);
}

/**
 * Resolves the default built `apps/web/dist` directory relative to this compiled file.
 */
export function resolveDefaultWebDistDir(): string | null {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../web/dist'),
    path.resolve(currentDir, '../../../../web/dist'),
  ];

  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

function setSecurityHeaders(reply: FastifyReply, cacheControl: string): void {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('x-frame-options', 'DENY');
  reply.header('referrer-policy', 'no-referrer');
  reply.header('cache-control', cacheControl);
}

function resolveCanonicalFile(rootRealDir: string, relPath: string): string | null {
  const candidate = path.resolve(rootRealDir, '.' + relPath);
  if (!isInsideRoot(rootRealDir, candidate)) {
    return null;
  }

  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    return null;
  }

  if (!isInsideRoot(rootRealDir, realCandidate)) {
    return null;
  }

  try {
    const st = statSync(realCandidate);
    if (!st.isFile()) {
      return null;
    }
  } catch {
    return null;
  }

  return realCandidate;
}

/**
 * Registers read-only static UI routes for a prebuilt Vite `apps/web/dist` directory.
 * Returns `true` if a valid directory containing `index.html` was mounted, else `false`.
 */
export function registerStaticUi(app: FastifyInstance, webDistDir: string | null): boolean {
  if (!webDistDir) {
    return false;
  }

  let rootRealDir: string;
  try {
    rootRealDir = realpathSync(webDistDir);
  } catch {
    return false;
  }

  const indexRealPath = resolveCanonicalFile(rootRealDir, '/index.html');
  if (!indexRealPath) {
    return false;
  }

  const serveFile = (reply: FastifyReply, filePath: string, mimeType: string, cacheControl: string, headOnly: boolean) => {
    setSecurityHeaders(reply, cacheControl);
    reply.type(mimeType);
    const content = readFileSync(filePath);
    if (headOnly) {
      reply.header('content-length', content.length);
      return reply.code(200).send();
    }
    return reply.code(200).send(content);
  };

  app.route({
    method: ['GET', 'HEAD'],
    url: '/*',
    handler: async (request, reply) => {
      const headOnly = request.method === 'HEAD';
      const rawUrl = request.raw.url ?? '/';
      const queryIndex = rawUrl.indexOf('?');
      const rawPath = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;

      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(rawPath);
      } catch {
        return reply.code(400).send({ errorCode: 'INVALID_PATH' });
      }

      if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        return reply.code(400).send({ errorCode: 'INVALID_PATH' });
      }

      if (decodedPath === '/api' || decodedPath.startsWith('/api/')) {
        return reply.code(404).send({ errorCode: 'NOT_FOUND' });
      }

      // Reject explicit traversal segments or dotfiles/dot-directories (e.g. /.env, /.git)
      const segments = decodedPath.split('/').filter((s) => s.length > 0);
      if (segments.some((seg) => seg === '..' || seg.startsWith('.'))) {
        return reply.code(404).send({ errorCode: 'NOT_FOUND' });
      }

      const normalizedRelPath = segments.length === 0 ? '/index.html' : `/${segments.join('/')}`;
      const ext = path.extname(normalizedRelPath).toLowerCase();

      // Extensionless routes fall back to the SPA entry point (index.html)
      if (ext === '') {
        return serveFile(reply, indexRealPath, HTML_MIME, 'no-cache', headOnly);
      }

      const mimeType = ALLOWED_MIME_TYPES[ext];
      if (!mimeType) {
        return reply.code(404).send({ errorCode: 'NOT_FOUND' });
      }

      const filePath = resolveCanonicalFile(rootRealDir, normalizedRelPath);
      if (!filePath) {
        return reply.code(404).send({ errorCode: 'NOT_FOUND' });
      }

      const isHashedAsset = normalizedRelPath.startsWith('/assets/');
      const cacheControl =
        normalizedRelPath === '/index.html'
          ? 'no-cache'
          : isHashedAsset
            ? 'public, max-age=31536000, immutable'
            : 'no-cache';

      return serveFile(reply, filePath, mimeType, cacheControl, headOnly);
    },
  });

  return true;
}
