import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

/**
 * Loads apps/server/.env relative to this script (never process.cwd()) so root
 * npm scripts like `npm run db:seed` and `npm run db:verify` always find the
 * single server environment file without duplicating credentials.
 * Existing shell/CI environment variables always take precedence.
 */
const currentDir = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ENV_PATH = path.resolve(currentDir, '../../apps/server/.env');

export function loadServerEnv(): void {
  dotenv.config({ path: SERVER_ENV_PATH, override: false });
}
