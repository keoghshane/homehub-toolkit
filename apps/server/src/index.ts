import { LOOPBACK_HOST, startServer } from './server.js';

export * from './server.js';

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('/index.js') || process.argv[1].endsWith('\\index.js'));

if (isDirectExecution) {
  startServer()
    .then(({ bundle, port }) => {
      const modeLabel = bundle.uiServed ? 'UI + API' : 'API only';
      process.stdout.write(`homehub-toolkit server listening on http://${LOOPBACK_HOST}:${port} (${modeLabel})\n`);

      let closing = false;
      const shutdown = () => {
        if (closing) {
          return;
        }
        closing = true;
        bundle.app
          .close()
          .then(() => process.exit(0))
          .catch(() => process.exit(1));
      };

      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch(() => {
      process.stderr.write('Failed to start homehub-toolkit server\n');
      process.exit(1);
    });
}
