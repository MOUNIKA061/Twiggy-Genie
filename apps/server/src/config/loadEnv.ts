import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

/**
 * Loads apps/server/.env relative to this file rather than process.cwd() so
 * server commands behave identically whether run from repo root or apps/server.
 * Existing shell/CI environment variables are never overwritten (override: false).
 */
const currentDir = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ENV_PATH = path.resolve(currentDir, '../../.env');

export function loadServerEnv(): void {
  dotenv.config({ path: SERVER_ENV_PATH, override: false });
}
