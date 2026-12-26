import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..');

let spawned: ChildProcess | null = null;

afterEach(async () => {
  if (spawned && spawned.exitCode === null) {
    spawned.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        spawned?.kill('SIGKILL');
        resolve();
      }, 3000);
      spawned?.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  spawned = null;
});

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) {
      results.push(full);
    }
  }
  return results;
}

function extractBarePackageName(specifier: string): string {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.slice(0, 2).join('/');
  }
  return specifier.split('/')[0] ?? specifier;
}

function collectRuntimeBareImports(srcDir: string): Set<string> {
  const pkgs = new Set<string>();
  const importRe = /\b(?:import|export)\s+(?!type\b)(?:[\s\S]*?\sfrom\s+)?['"]([^./][^'"]*)['"]/g;
  for (const file of walkTsFiles(srcDir)) {
    const content = readFileSync(file, 'utf8');
    for (const match of content.matchAll(importRe)) {
      const spec = match[1];
      if (!spec || spec.startsWith('node:')) continue;
      // Ignore `import type { ... }` statements or type-only re-exports.
      const before = match[0];
      if (/^(import|export)\s+type\b/.test(before.trim())) continue;
      pkgs.add(extractBarePackageName(spec));
    }
  }
  return pkgs;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to get ephemeral port')));
        return;
      }
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

describe('Docker production packaging & shell-mode startup regression tests', () => {
  it('declares every runtime bare import of @twiggy/server and @twiggy/shared in dependencies (never devDependencies)', () => {
    const serverPkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'apps/server/package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const sharedPkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'packages/shared/package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

    const serverDeps = new Set(Object.keys(serverPkg.dependencies ?? {}));
    const serverDevDeps = new Set(Object.keys(serverPkg.devDependencies ?? {}));
    const serverImports = collectRuntimeBareImports(path.join(REPO_ROOT, 'apps/server/src'));

    expect(serverImports.has('@modelcontextprotocol/client')).toBe(true);
    for (const pkg of serverImports) {
      expect(
        serverDeps.has(pkg),
        `Runtime import "${pkg}" in apps/server/src must be listed in apps/server/package.json dependencies (found in devDependencies: ${serverDevDeps.has(pkg)})`,
      ).toBe(true);
      expect(
        serverDevDeps.has(pkg),
        `Runtime import "${pkg}" must not remain in apps/server/package.json devDependencies`,
      ).toBe(false);
    }

    const sharedDeps = new Set(Object.keys(sharedPkg.dependencies ?? {}));
    const sharedImports = collectRuntimeBareImports(path.join(REPO_ROOT, 'packages/shared/src'));
    for (const pkg of sharedImports) {
      expect(
        sharedDeps.has(pkg),
        `Runtime import "${pkg}" in packages/shared/src must be listed in packages/shared/package.json dependencies`,
      ).toBe(true);
    }
  });

  it('does not mark any @twiggy/server or @twiggy/shared runtime dependency as dev:true in package-lock.json', () => {
    const serverPkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'apps/server/package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string; dev?: boolean; link?: boolean }>;
    };

    for (const dep of Object.keys(serverPkg.dependencies ?? {})) {
      if (dep === '@twiggy/shared') continue;
      const entry = lock.packages[`node_modules/${dep}`];
      expect(entry, `Missing lockfile entry for node_modules/${dep}`).toBeDefined();
      expect(
        Boolean(entry?.dev),
        `Lockfile marks runtime dependency node_modules/${dep} as dev:true — npm ci --omit=dev will omit it in Docker!`,
      ).toBe(false);
    }
  });

  it('uses /health (not /ready) for Docker backend health checks', () => {
    const dockerfile = readFileSync(path.join(REPO_ROOT, 'docker/backend.Dockerfile'), 'utf8');
    const compose = readFileSync(path.join(REPO_ROOT, 'compose.yaml'), 'utf8');

    expect(dockerfile).toMatch(/HEALTHCHECK[\s\S]*\/health/);
    expect(dockerfile).not.toMatch(/HEALTHCHECK[\s\S]*\/ready/);
    expect(compose).toMatch(/healthcheck:[\s\S]*\/health/);
    expect(compose).not.toMatch(/healthcheck:[\s\S]*\/ready/);
  });

  it('starts cleanly in NODE_ENV=production without Supabase, Gemini, or Groq credentials', async () => {
    const distEntry = path.join(REPO_ROOT, 'apps/server/dist/index.js');
    if (!existsSync(distEntry)) {
      // Allow skipping cleanly only if server hasn't been compiled yet; `npm run build` runs in CI.
      return;
    }

    const port = await getFreePort();
    spawned = spawn(process.execPath, [distEntry], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(port),
        LOG_LEVEL: 'error',
        // Explicit empty strings prevent dotenv (override: false) from injecting local .env secrets.
        SUPABASE_URL: '',
        SUPABASE_PUBLISHABLE_KEY: '',
        SUPABASE_SECRET_KEY: '',
        GEMINI_API_KEY: '',
        GEMINI_MODEL: '',
        GROQ_API_KEY: '',
        GROQ_MODEL: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    spawned.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    let healthy = false;
    for (let i = 0; i < 80; i += 1) {
      if (spawned.exitCode !== null) {
        throw new Error(`Backend exited early with code ${spawned.exitCode}. stderr=${stderr}`);
      }
      try {
        const res = await fetch(`${baseUrl}/health`);
        if (res.status === 200) {
          healthy = true;
          break;
        }
      } catch {
        // Server still booting
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    expect(healthy, `Backend did not respond 200 on /health. stderr=${stderr}`).toBe(true);

    const readyRes = await fetch(`${baseUrl}/ready`);
    expect(readyRes.status).toBe(503);
    const readyBody = (await readyRes.json()) as {
      data: { ready: boolean; mode: string; dependencies: { gemini: { status: string } } };
    };
    expect(readyBody.data.ready).toBe(false);
    expect(readyBody.data.mode).toBe('shell');
    expect(readyBody.data.dependencies.gemini.status).toBe('not_configured');

    const statusRes = await fetch(`${baseUrl}/api/v1/status`);
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      data: { capabilities: { genieAgentEnabled: boolean }; contracts: { mcpTools: string[] } };
    };
    expect(statusBody.data.capabilities.genieAgentEnabled).toBe(false);
    expect(statusBody.data.contracts.mcpTools).toHaveLength(8);
  }, 15_000);
});
