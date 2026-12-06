import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

type PackageInfo = { name?: string; version?: string; exports?: Record<string, unknown> };
type Registration = { id: string; revision?: string };
function readJson(file: string): PackageInfo {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as PackageInfo;
}
function sourceFiles(folder: string, budget: { left: number }): string[] {
  if (!fs.existsSync(folder) || budget.left <= 0) return [];
  const result: string[] = [];
  for (const entry of fs
    .readdirSync(folder, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))) {
    if (--budget.left < 0) break;
    const next = path.join(folder, entry.name);
    if (entry.isDirectory()) result.push(...sourceFiles(next, budget));
    else if (entry.isFile() && /\.(ts|js|json)$/.test(entry.name) && !entry.name.endsWith('.d.ts'))
      result.push(next);
  }
  return result;
}

/** Source discovery is a candidate search, not evidence of renderer compatibility. */
export function discoverUi(
  appRoot: string,
  frameworkRoot: string,
  query: string,
  registrations: Registration[],
) {
  const packages = path.join(fs.realpathSync(frameworkRoot), 'packages');
  const resolve = createRequire(path.join(fs.realpathSync(appRoot), 'package.json'));
  const active = new Set(registrations.map(({ id }) => id));
  const terms = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const families = [];
  const matches = [];
  for (const entry of fs
    .readdirSync(packages, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !/^ui(?:-|$)/.test(entry.name)) continue;
    const base = path.join(packages, entry.name);
    if (!fs.existsSync(path.join(base, 'package.json'))) continue;
    const manifest = readJson(path.join(base, 'package.json'));
    if (!manifest.name?.startsWith('@victframework/ui')) continue;
    const packageName = manifest.name;
    let resolvable: string | null = null;
    try {
      resolvable = resolve.resolve(
        packageName + (manifest.exports?.['./authoring'] ? '/authoring' : ''),
      );
    } catch {
      /* absent or export not resolvable */
    }
    const docs = fs
      .readdirSync(base, { withFileTypes: true })
      .filter(
        (e) =>
          e.isFile() &&
          /^(README|COVERAGE|PRESENTATION|CATALOG-USAGE|FOUNDATION-CATALOG)\.md$/i.test(e.name),
      )
      .map((e) => e.name);
    const authoringExport = manifest.exports?.['./authoring'] ? packageName + '/authoring' : null;
    families.push({
      package: packageName,
      frameworkVersion: manifest.version,
      resolvable,
      authoringExport,
      docs,
      boundary: 'resolution does not prove matching versions, registration, or rendering',
    });
    const budget = { left: 240 };
    const budgetCore = { left: 240 };
    const files = [
      ...sourceFiles(path.join(base, 'src', 'authoring'), budget),
      ...sourceFiles(path.join(base, 'src', 'catalog'), budgetCore),
      ...['src/authoring.ts', 'src/index.ts', 'catalog-coverage.json']
        .map((p) => path.join(base, p))
        .filter((p) => fs.existsSync(p)),
    ];
    const found = new Set<string>();
    for (const file of files) {
      if (fs.statSync(file).size > 1024 * 1024) continue;
      const raw = fs.readFileSync(file, 'utf8');
      for (const item of raw.matchAll(/['"](vict\.[a-z][a-z0-9.-]+)['"]/g)) {
        const id = item[1];
        if (!id || /(?:^|\.)(?:svelte|capture|ui-component-abi)(?:\.|$)/.test(id) || found.has(id))
          continue;
        if (terms.length && !terms.some((t) => id.includes(t))) continue;
        found.add(id);
        const registrationsForId = registrations.filter((x) => x.id === id);
        const status = active.has(id)
          ? 'selected-by-adapter'
          : resolvable
            ? 'resolvable-not-selected'
            : 'framework-source-only';
        matches.push({
          id,
          package: packageName,
          status,
          selectedRevisions: registrationsForId.map((x) => x.revision).filter(Boolean),
          authoringExport,
          source:
            path.relative(base, file).split(path.sep).join('/') +
            ':' +
            raw.slice(0, item.index).split('\n').length,
          rank: terms.filter((t) => id.includes(t)).length,
        });
      }
    }
  }
  matches.sort(
    (a, b) => b.rank - a.rank || a.id.localeCompare(b.id) || a.package.localeCompare(b.package),
  );
  return {
    query,
    scope:
      'Selected framework checkout public UI packages and resolvable app exports. Matches are source leads, not a complete control registry or compatibility proof.',
    families,
    matches,
  };
}
