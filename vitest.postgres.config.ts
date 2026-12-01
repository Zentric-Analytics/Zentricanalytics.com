import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Explicit opt-in integration suite. Each test verifies its disposable DB target.
export default defineConfig({
  test: { include: ['tests/integration/**/*.pg.ts'], fileParallelism: false, testTimeout: 60_000 },
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
