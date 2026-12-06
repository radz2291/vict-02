import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../.agents/skills/vict-app-foundry/', import.meta.url));
const files = await readdir(root, { recursive: true, withFileTypes: true });
const read = (name) => readFile(resolve(root, name), 'utf8');
assert.match(await read('SKILL.md'), /^---\r?\nname: vict-app-foundry\r?\n/);
assert.match(await read('agents/openai.yaml'), /\$vict-app-foundry/);
let links = 0;
for (const file of files.filter((entry) => entry.isFile())) {
  const path = resolve(file.parentPath, file.name);
  const content = await readFile(path, 'utf8');
  assert.doesNotMatch(
    content,
    /MyTingkap|\bRZ1\b|\.codex[\\/]skills|C:\/vhost026|Desktop[\\/]RZ/i,
    path,
  );
  if (path.endsWith('.mjs'))
    execFileSync(process.execPath, ['--check', path], { stdio: 'inherit' });
  if (!path.endsWith('.md')) continue;
  for (const [, link] of content.matchAll(/\]\(([^\s)]+)\)/g)) {
    if (/^(?:https?:|mailto:|#)/.test(link)) continue;
    const target = resolve(dirname(path), link.split('#')[0]);
    assert.ok(target.startsWith(root.endsWith(sep) ? root : root + sep), link);
    await stat(target);
    links++;
  }
}
console.log(
  `Foundry skill: validated ${links} bundled links, metadata, portable paths and JavaScript syntax.`,
);
