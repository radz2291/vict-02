#!/usr/bin/env node
/** Bounded real example: independent Calibration Bench brief and installer. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('./standalone/', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const target = resolve(process.argv[2] ?? '');
if (!process.argv[2] || readdirSync(target).length)
  throw Error('Provide an empty target directory.');
const packageSet = process.argv[3];
if (!packageSet) throw Error('Provide the exact compatible release-set JSON path.');
const pins = JSON.parse(readFileSync(resolve(packageSet), 'utf8'));
const dependencies = [
  '@victframework/application',
  '@victframework/appdata-sqlite',
  '@victframework/scaffolder',
  '@victframework/sdk',
  '@victframework/ui-svelte',
  'svelte',
];
const devDependencies = ['vite', '@sveltejs/vite-plugin-svelte'];
function exact(list) {
  return Object.fromEntries(
    list.map((name) => {
      const pin = pins[name];
      if (typeof pin !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9a-z.]+)?$/.test(pin))
        throw Error('Exact dependency pin unavailable: ' + name);
      return [name, pin];
    }),
  );
}
const manifest = {
  name: 'calibration-bench',
  private: true,
  type: 'module',
  engines: { node: '>=24' },
  scripts: { start: 'vite --config vite.config.mjs' },
  dependencies: exact(dependencies),
  devDependencies: exact(devDependencies),
};
const mk = (id, path, screenId, nav) => ({
  id,
  path,
  screenId,
  ...(nav ? { nav: { label: nav } } : {}),
});
const files = ['declarations/inspection.yaml', 'declarations/reference.yaml'];
const request = {
  app: {
    format: 'vict-composite@1',
    app: {
      id: 'app.calibration-bench',
      name: 'Calibration Bench',
      revision: '1',
      composition: { navigation: 'sidebar' },
    },
    modules: files,
  },
  fragments: [
    [
      files[0],
      {
        id: 'inspection',
        routes: [
          mk('inspection', '/inspection', 'calibration.inspection', 'Bench'),
          mk('inspection-record', '/inspection/:id', 'calibration.inspection'),
        ],
        screens: [
          {
            id: 'calibration.inspection',
            title: 'Optics bench calibration',
            layout: [
              {
                name: 'main',
                surfaces: [
                  {
                    role: 'text',
                    id: 'inspection.intro',
                    content: 'Record the difference between the reference and measured result.',
                  },
                  { role: 'form', id: 'inspection.form', formId: 'calibration.form' },
                ],
              },
            ],
          },
        ],
        actions: [
          {
            kind: 'mutation',
            id: 'calibration.record',
            revision: '1',
            resourceId: 'calibration_log',
            resourceRevision: '1',
            op: 'update',
            inputContractId: 'calibration.input',
            inputContractRevision: '1',
            outputContractId: 'calibration.row',
            outputContractRevision: '1',
          },
        ],
        resources: [
          {
            schema: 'vict.resource@1',
            id: 'calibration_log',
            revision: '1',
            identity: { key: 'id' },
            fields: [
              { name: 'id', type: 'string', required: true },
              { name: 'observation', type: 'string', required: true },
            ],
            queries: { detail: {} },
            mutations: [
              {
                op: 'create',
                effect: 'write',
                inputContractId: 'calibration.row',
                permissions: ['calibration.seed'],
              },
              {
                op: 'update',
                effect: 'write',
                inputContractId: 'calibration.input',
                outputContractId: 'calibration.row',
                permissions: ['calibration.update'],
              },
            ],
          },
        ],
        forms: [
          {
            formId: 'calibration.form',
            resourceId: 'calibration_log',
            resourceRevision: '1',
            inputContractId: 'calibration.input',
            inputContractRevision: '1',
            submitActionId: 'calibration.record',
            fields: [
              { name: 'observation', label: 'Measurement note', widget: 'text', required: true },
            ],
          },
        ],
        contractRefs: [
          { id: 'calibration.input', revision: '1' },
          { id: 'calibration.row', revision: '1' },
        ],
        purposes: {
          'action:calibration.record':
            'Save the technician’s observation in the current bench log.',
        },
      },
    ],
    [
      files[1],
      {
        id: 'reference',
        routes: [mk('reference', '/reference', 'calibration.reference', 'Procedure')],
        screens: [
          {
            id: 'calibration.reference',
            title: 'Reference procedure',
            layout: [
              {
                name: 'main',
                surfaces: [
                  {
                    role: 'text',
                    id: 'reference.copy',
                    content:
                      'Zero the bench, position the reference, and record a single measurement note.',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  ],
};
writeFileSync(join(target, 'request.json'), JSON.stringify(request), { flag: 'wx' });
const cli = (kind, arg) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        join(
          dirname(createRequire(import.meta.url).resolve('@victframework/scaffolder')),
          'cli.js',
        ),
        'composite',
        kind,
        target,
        join(folder, 'bindings.mjs'),
        arg,
      ],
      { cwd: root, encoding: 'utf8', timeout: 30000 },
    ),
  );
const scaffold = cli('scaffold', join(target, 'request.json'));
const sourceEvidence = cli('check', '--source-evidence').sourceEvidence;
for (const file of ['bindings.mjs', 'browser.mjs', 'host.mjs', 'index.html', 'vite.config.mjs'])
  copyFileSync(join(folder, file), join(target, file)); // target was clean; authored binding/transport files now owned by the app
writeFileSync(join(target, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', {
  flag: 'wx',
});
writeFileSync(
  join(target, 'README.md'),
  [
    '# Calibration Bench',
    '',
    'Install the exact compatible packages in package.json, then run npm start from this directory.',
    'Open http://127.0.0.1:5394/inspection/optics-bench. Choose Technician, save a note, then visit Procedure.',
    'The loopback session selector is a synthetic test role chooser, not production authentication.',
    'The YAML feature modules own product behavior. bindings.mjs contains the registered native parsers only.',
  ].join('\n') + '\n',
  { flag: 'wx' },
);
console.log(JSON.stringify({ scaffold, sourceEvidence, manifest }, null, 2));
