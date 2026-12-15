import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const output = new URL('../dist/authoring/', import.meta.url);
mkdirSync(output, { recursive: true });

// Compile only the closed, metadata-only dependency graph. No bundler,
// Svelte loader, DOM globals, or runtime dependency is required by consumers.
const modules = ['chat-extended-descriptors', 'passive-data', 'passive-descriptors', 'conversation-metadata'];
for (const module of modules) {
  const source = new URL('../src/authoring/' + module + '.ts', import.meta.url);
  const target = new URL(module + '.js', output);
  const compiled = stripTypeScriptTypes(readFileSync(source, 'utf8'));
  writeFileSync(target, '// Generated from src/authoring/' + module + '.ts.\n' + compiled);
}
