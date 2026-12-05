import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['nonchat.test.mjs'], fileParallelism: false, maxWorkers: 1, testTimeout: 30000, hookTimeout: 30000 } });
