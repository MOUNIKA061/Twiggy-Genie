import { defineConfig } from 'vitest/config';

// Cap worker concurrency to prevent CPU startup starvation on default 5s test timeouts
// when running all integration test suites (including real HTTP/MCP servers) together.
export default defineConfig({
  test: {
    maxWorkers: process.env.CI ? 2 : 4,
    exclude: ['**/node_modules/**', '**/dist/**', '**/.worktrees/**'],
  },
});
