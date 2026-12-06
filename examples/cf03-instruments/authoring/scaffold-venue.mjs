/**
 * Convert the venue producer's brief into a structured request for the public
 * composite scaffolder. Reuse the qualified Stage 03 specialist bindings;
 * the draft owns its title, screens, navigation, text, purpose, and modules.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const dir = resolve(
  process.argv[2] ??
    (() => {
      throw Error('Provide an empty target directory');
    })(),
);
if (readdirSync(dir).length !== 0) throw Error('Provide an empty target directory');
const fixture = join(root, 'examples/cf03-shift-desk');
const read = (name) => parse(readFileSync(join(fixture, 'declarations', name + '.yaml'), 'utf8'));
const operations = read('desk');
const followUp = read('follow-up');
operations.id = 'room-reset';
operations.routes[0].nav.label = 'Venue Reset';
operations.screens[0].title = 'Venue reset workspace';
operations.screens[0].layout[0].surfaces[0].content =
  'Capture the room condition before handing over to the next crew.';
operations.forms[0].fields[0].label = 'Room condition';
operations.purposes['action:shift.edit-desk'] =
  'Record the room condition that the crew physically observed.';
followUp.id = 'crew-handover';
followUp.routes[0].nav.label = 'Crew Follow-ups';
followUp.screens[0].title = 'Scheduled follow-ups for the next crew';
followUp.purposes['action:shift.run-follow-up'] =
  'Review the recorded room condition and queue a follow-up for handover.';

const request = {
  app: {
    format: 'vict-composite@1',
    app: {
      id: 'app.venue-reset',
      name: 'Venue Reset',
      revision: '1',
      composition: { navigation: 'sidebar' },
    },
    modules: ['declarations/room-reset.yaml', 'declarations/crew-handover.yaml'],
  },
  fragments: [
    ['declarations/room-reset.yaml', operations],
    ['declarations/crew-handover.yaml', followUp],
  ],
};
const requestPath = join(dir, 'authoring-request.json');
writeFileSync(requestPath, JSON.stringify(request, null, 2), { flag: 'wx' });
const adapter = join(fixture, 'contracts.ts');
const cli = (command, option) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'packages/scaffolder/dist/cli.js',
        'composite',
        command,
        dir,
        adapter,
        option,
      ],
      { cwd: root, encoding: 'utf8', timeout: 50000 },
    ),
  );
const generated = cli('scaffold', requestPath);
const proof = cli('check', '--source-evidence');
const config = {
  launch: 'node_modules/.bin/vite --config examples/cf03-shift-desk/vite.config.ts',
  cwd: root,
  environment: {
    CF03_SHIFT_SOURCE_ROOT: dir,
    CF03_SHIFT_DATA_DIR: join(dir, '.data'),
  },
  entry: 'http://127.0.0.1:5273/desk/current',
};
writeFileSync(join(dir, 'local-start.json'), JSON.stringify(config, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ generated, proof, config }, null, 2));
