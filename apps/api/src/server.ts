import path from 'node:path';
import { createApp } from './app.js';

const PORT = Number.parseInt(process.env['PORT'] ?? '3001', 10);
const HOST = process.env['HOST'] ?? '127.0.0.1';
const DB_PATH =
  process.env['CYCLING_DB_PATH'] ??
  path.resolve(process.cwd(), 'data', 'cycling-cache.sqlite');

async function main(): Promise<void> {
  const { app, close } = await createApp({
    dbPath: DB_PATH,
    logger: true,
    seedBundledRoutes: true,
    hydrateBundledElevations: true,
  });

  const shutdown = async () => {
    await close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: PORT, host: HOST });
}

main().catch((err) => {
  console.error('Failed to start @swiss-cycling/api:', err);
  process.exit(1);
});
