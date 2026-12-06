#!/usr/bin/env node
/** Legacy scaffolding remains available; agent composition selects a host explicitly. */
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import {
  APPLICATION_PLAYBOOK_CATALOG,
  compileApplicationPlaybook,
} from '@victframework/application';
import { SCAFFOLD_HOST_CATALOG, scaffoldVictApp, scaffoldVictHost } from './index.js';

const argv = process.argv.slice(2);

function readJson(path: string): unknown {
  if (!statSync(path).isFile()) throw Error('INVALID_JSON_INPUT');
  const fd = openSync(path, 'r');
  try {
    const maxBytes = 256 * 1024;
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw Error('INVALID_JSON_INPUT');
    const buffer = Buffer.alloc(maxBytes + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = readSync(fd, buffer, bytes, buffer.length - bytes, null);
      if (count === 0) break;
      bytes += count;
    }
    if (bytes !== stat.size || bytes > maxBytes) throw Error('INVALID_JSON_INPUT');
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytes)),
    ) as unknown;
  } finally {
    closeSync(fd);
  }
}

if (argv[0] === 'composite' && argv[1] === 'discover') {
  try {
    const [, , appRoot, frameworkRoot, query, adapter] = argv;
    if (!appRoot || !frameworkRoot || query === undefined || argv.length > 6)
      throw Error(
        'Usage: vict-scaffold composite discover <app-root> <framework-root> <query> [trusted-local-adapter.mjs]',
      );
    const { resolve } = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const { discoverUi } = await import('./ui-discovery.js');
    const selected = adapter ? await import(pathToFileURL(resolve(adapter)).href) : {};
    console.log(
      JSON.stringify(
        discoverUi(
          resolve(appRoot),
          resolve(frameworkRoot),
          query,
          selected.descriptors ?? selected.nativeOptions?.uiExtensions ?? [],
        ),
      ),
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    process.exitCode = 1;
  }
} else if (argv[0] === 'composite') {
  const [, command, root, adapterPath, requestPath] = argv;
  try {
    const expectsRequest = ['wire', 'scaffold', 'add-module'].includes(command ?? '');
    const showSourceEvidence = command === 'check' && requestPath === '--source-evidence';
    if (
      !root ||
      !adapterPath ||
      !['catalog', 'scaffold', 'wire', 'check', 'add-module'].includes(command ?? '') ||
      argv.length !== (expectsRequest || showSourceEvidence ? 5 : 4)
    ) {
      throw new Error(
        'Usage: vict-scaffold composite <catalog|scaffold|wire|check|add-module> <project> <trusted-local-adapter.mjs> [request.json | --source-evidence on check]',
      );
    }
    const { pathToFileURL } = await import('node:url');
    const { resolve } = await import('node:path');
    const { nativeOptions, descriptors } = await import(pathToFileURL(resolve(adapterPath)).href);
    const { scaffold, wire, checked, addModule, compositeDeclarationReferences } =
      await import('./composite.js');
    const input = expectsRequest && requestPath ? readJson(requestPath) : undefined;
    const result =
      command === 'catalog'
        ? {
            components: (descriptors ?? nativeOptions.uiExtensions ?? []).map(
              (item: { id: string }) => item.id,
            ),
          }
        : command === 'scaffold'
          ? scaffold(resolve(root), input as Record<string, unknown>, nativeOptions)
          : command === 'add-module'
            ? addModule(resolve(root), input as Record<string, unknown>, nativeOptions)
            : command === 'wire'
              ? wire(resolve(root), input as Record<string, unknown>, nativeOptions)
              : (() => {
                  const { candidate, sourceEvidence } = checked(resolve(root), nativeOptions);
                  const declarationRefs = compositeDeclarationReferences(candidate);
                  return {
                    app: candidate.declaration.id,
                    sources: candidate.sources,
                    actions: candidate.declaration.actions.map((item) => item.id),
                    ...(showSourceEvidence ? { sourceEvidence } : {}),
                    ...(declarationRefs ? { declarationRefs } : {}),
                  };
                })();
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(
      JSON.stringify({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    process.exitCode = 1;
  }
} else {
  if (argv[0] === 'catalog' && argv.length === 1) {
    console.log(
      JSON.stringify(
        {
          playbooks: APPLICATION_PLAYBOOK_CATALOG,
          hosts: SCAFFOLD_HOST_CATALOG,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }
  if (argv[0] === 'playbook' && argv.length === 2 && argv[1] !== undefined) {
    try {
      const result = compileApplicationPlaybook(readJson(argv[1]));
      if (!result.ok) {
        console.error(JSON.stringify(result));
        process.exit(1);
      }
      // The portable declaration, not a rendering plan, can travel between hosts.
      console.log(
        JSON.stringify({
          ...result.provenance,
          applicationVersion: result.plan.applicationVersion,
          declaration: JSON.parse(result.declarationJson) as unknown,
        }),
      );
      process.exit(0);
    } catch {
      console.error(JSON.stringify({ ok: false, code: 'INVALID_JSON_INPUT' }));
      process.exit(2);
    }
  }

  function usage(): never {
    console.error(
      'Usage: vict-scaffold <targetDir> <appName> [packageName] --release-set <file.json>' +
        ' [--host sveltekit-sqlite@1] [--playbook <request.json>] [--declaration yaml|ts] [--json]\n' +
        '       vict-scaffold catalog | playbook <request.json>',
    );
    process.exit(2);
  }

  const positional: string[] = [];
  const flags = new Map<string, string>();
  let jsonOutput = false;
  const validFlags = new Set(['--release-set', '--host', '--playbook', '--declaration']);
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === undefined) usage();
    if (item === '--json') {
      if (jsonOutput) usage();
      jsonOutput = true;
    } else if (item.startsWith('--')) {
      const value = argv[++index];
      if (
        !validFlags.has(item) ||
        flags.has(item) ||
        value === undefined ||
        value.startsWith('--')
      ) {
        usage();
      }
      flags.set(item, value);
    } else positional.push(item);
  }

  const [targetDir, appName, packageName] = positional;
  const releasePath = flags.get('--release-set');
  const hostLane = flags.get('--host');
  const playbookPath = flags.get('--playbook');
  const declaration = flags.get('--declaration');
  if (
    targetDir === undefined ||
    appName === undefined ||
    releasePath === undefined ||
    positional.length > 3 ||
    (playbookPath !== undefined && hostLane === undefined) ||
    (declaration !== undefined && hostLane === undefined) ||
    (declaration !== undefined && declaration !== 'yaml' && declaration !== 'ts') ||
    (declaration === 'yaml' && playbookPath === undefined)
  )
    usage();

  let platformDependencies: Readonly<Record<string, string>>;
  let playbook: unknown;
  try {
    platformDependencies = readJson(releasePath) as Readonly<Record<string, string>>;
    playbook = playbookPath === undefined ? undefined : readJson(playbookPath);
  } catch {
    console.error(
      jsonOutput
        ? JSON.stringify({ status: 'refused', reason: 'INVALID_JSON_INPUT' })
        : 'Refused: INVALID_JSON_INPUT',
    );
    process.exit(2);
  }

  const options = { targetDir, appName, packageName, platformDependencies };
  const result =
    hostLane === undefined
      ? scaffoldVictApp(options)
      : scaffoldVictHost({
          ...options,
          hostLane,
          playbook,
          ...(declaration === 'yaml' || declaration === 'ts' ? { declaration } : {}),
        });
  if (jsonOutput) {
    console.log(JSON.stringify(result));
    process.exit(result.status === 'created' || result.status === 'unchanged' ? 0 : 1);
  }
  if (result.status === 'created') {
    console.log('Created ' + result.files.length + ' files.');
    process.exit(0);
  }
  if (result.status === 'unchanged') {
    console.log('Already up to date; nothing changed.');
    process.exit(0);
  }
  if (result.status === 'conflict') {
    console.error('Refusing to overwrite existing files:');
    for (const conflict of result.conflicts) console.error('  - ' + conflict);
    process.exit(1);
  }
  console.error('Refused: ' + result.reason);
  process.exit(1);
}
