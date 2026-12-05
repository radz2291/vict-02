import { defineConfig } from 'vitest/config';

// These host-boundary tests need no Svelte compiler or provider runtime.
export default defineConfig({
  test: { include: ['packages/hosted/test/**/*.test.ts'], environment: 'node' },
});
