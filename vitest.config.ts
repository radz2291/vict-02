import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';
import mediaProject from './packages/ui-media-svelte/vitest.config.js';
import patternsProject from './packages/ui-patterns-svelte/vitest.config.js';

const resolveFromRoot = (relative: string): string =>
  fileURLToPath(new URL(relative, import.meta.url));

// Vitest resolves workspace package names directly to their TypeScript sources so
// tests exercise source without requiring a prior build. Longest prefixes first.
const aliases = {
  '@victframework/ui': resolveFromRoot('packages/ui/src/index.ts'),
  '@victframework/kernel/testing': resolveFromRoot('packages/kernel/src/testing.ts'),
  '@victframework/kernel': resolveFromRoot('packages/kernel/src/index.ts'),
  '@victframework/contracts/sha256': resolveFromRoot('packages/contracts/src/sha256.ts'),
  '@victframework/contracts/zod': resolveFromRoot('packages/contracts/src/zod/index.ts'),
  '@victframework/contracts': resolveFromRoot('packages/contracts/src/index.ts'),
  '@victframework/runtime/testing': resolveFromRoot('packages/runtime/src/testing.ts'),
  '@victframework/runtime': resolveFromRoot('packages/runtime/src/index.ts'),
  '@victframework/store-sqlite': resolveFromRoot('packages/store-sqlite/src/index.ts'),
  '@victframework/store-postgres': resolveFromRoot('packages/store-postgres/src/index.ts'),
  '@victframework/hosted/vercel': resolveFromRoot('packages/hosted/src/vercel.ts'),
  '@victframework/hosted': resolveFromRoot('packages/hosted/src/index.ts'),
  '@victframework/appdata-sqlite': resolveFromRoot('packages/appdata-sqlite/src/index.ts'),
  '@victframework/scaffolder': resolveFromRoot('packages/scaffolder/src/index.ts'),
  '@victframework/application/testing': resolveFromRoot('packages/application/src/testing.ts'),
  '@victframework/application/renderer': resolveFromRoot('packages/application/src/renderer.ts'),
  '@victframework/application': resolveFromRoot('packages/application/src/index.ts'),
  '@victframework/sdk/zod': resolveFromRoot('packages/sdk/src/zod.ts'),
  '@victframework/sdk': resolveFromRoot('packages/sdk/src/index.ts'),
  '@victframework/mastra': resolveFromRoot('packages/mastra/src/index.ts'),
  '@victframework/control': resolveFromRoot('packages/control/src/index.ts'),
  '@victframework/server': resolveFromRoot('packages/server/src/index.ts'),
  '@victframework/cli': resolveFromRoot('packages/cli/src/index.ts'),
};

export default defineConfig({
  test: {
    environment: 'node',
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/*/test/**/*.test.ts',
            'packs/*/test/**/*.test.ts',
            // Permanent regression coverage for the shared verifier rules
            // (scripts/lib/*) used by the release-gate verifiers.
            'scripts/test/**/*.test.mjs',
          ],
          // The Svelte renderer runs in its own DOM-level project (svelte
          // plugin + happy-dom) — never double-run without its toolchain.
          // The Mastra adapter runs in its own project with a network guard
          // (its suites must fail on any unexpected network request) — never
          // double-run without that guard.
          exclude: [
            'packages/ui-svelte/**',
            'packages/ui-media-svelte/**',
            'packages/ui-patterns-svelte/**',
            'packages/mastra/**',
            'packages/ui-editor/**/*.svelte.test.ts',
            'packages/ui-ai-svelte/**/*.svelte.test.ts',
            'packages/ui-flow-svelte/**/*.svelte.test.ts',
          ],
        },
        resolve: { alias: aliases },
      },
      {
        test: {
          name: 'mastra',
          include: ['packages/mastra/test/**/*.test.ts'],
          // No setup file in this repo guards the network by default, so the
          // adapter project installs its own offline guard (below) that fails
          // the first unexpected socket/fetch attempt.
          // setupFiles: ['./packages/mastra/test/offline-guard.mjs'],
        },
        resolve: { alias: aliases },
      },
      {
        test: {
          name: 'renderer',
          server: { deps: { inline: ['bits-ui', 'runed', '@internationalized/date', '@xyflow/svelte', '@lucide/svelte', '@shadcn-svelte/primitives'] } },
          // The permanent Svelte renderer implementation (ui-svelte — the
          // sole renderer package since the facade retirement) plus the
          // editor's svelte-component tests (U2 tooling surfaces).
          include: [
            'packages/ui-svelte/test/**/*.test.ts',
            'packages/ui-editor/test/**/*.svelte.test.ts',
          ],
          environment: 'happy-dom',
        },
        resolve: { alias: aliases, conditions: ['browser'] },
        plugins: [svelte()],
      },
      // Preserve each package's standalone DOM setup and resolver conditions.
      // Media includes the parser's inert happy-dom resource-loading fences.
      { ...mediaProject, test: { ...mediaProject.test, name: 'ui-media-svelte' } },
      { ...patternsProject, test: { ...patternsProject.test, name: 'ui-patterns-svelte' } },
      {
        test: {
          name: 'integration',
          include: ['examples/**/*.test.ts'],
          // The SvelteKit applications run their own DOM/browser-level
          // projects (svelte/sveltekit toolchain) — excluded here so they
          // are never double-run without their toolchains.
          exclude: [
            'examples/application-proof/**',
            'examples/reference-app/**',
            'examples/ui-showcase/**',
            'examples/ui-authoring-proof/**',
            // The design proof runs its own vitest project (its tests mount
            // Svelte editor components via @victframework/ui-editor, which
            // needs the svelte toolchain this project deliberately lacks).
            'examples/ui-design-proof/**',
            // Same class: the u4-consumer suite mounts the Svelte catalog
            // renderer (ui-svelte sources), so it runs through its own
            // svelte-toolchain vite config (16/16 there; verified packed in
            // the isolated consumer). Under this project it would only fail
            // collection parsing .svelte imports.
            'examples/u4-consumer/**',
          ],
        },
        resolve: { alias: aliases },
      },
    ],
  },
});
