# VICT App Map · CF03 Stage 04

Read-only browser proof for Shift Desk's installed structure and the Designer's graph-first experience. The user-facing inspector starts with routes, actions, schedules, workflows, agents and data resources. Choose a card or an outline item; the right panel follows the same selection. Use **Revision details** for the identities behind the evidence labels.

## Run on Node 24

From this repository's root with the lockfile-installed workspace dependencies:

```sh
npm run build:hosted
npm run build -w @victframework/appdata-sqlite -w @victframework/application -w @victframework/scaffolder
node_modules/.bin/vite --config examples/cf03-app-map/vite.config.ts
```

Open <http://127.0.0.1:5274>. This is a local synthetic fixture, not a deployed viewer. It mounts the real Stage 03 Shift Desk app and inspects the selected native host. The default inspector cannot invoke actions or the scheduler, publish a draft, choose a release or authorize receipt access. **UI-only fixture** and **Designer comparison** use the same compiled UI source with VICT canvas components. No installed app, run, handler or workflow is asserted on that lane.

## Browser proof

```sh
CF03_CHROMIUM=/path/to/chromium CF03_MAP_EVIDENCE_DIR=/tmp/vict-map-evidence bash examples/cf03-app-map/verify-browser.sh
```

The script runs its own Vite server, Chromium and a separate optional keyed local proof listener. The proof listener is not mounted in the inspector and is not reachable by the browser origin; it controls the real host's revision selection and UTC occurrence and captures native receipts. It is disabled unless **both** independent random fixture credentials and a separate port are provided. The Chromium proof uses a scoped, HTTP-only receipt cookie installed out-of-band, after proving structure-only denial with the same attempt ID. No model account, record payload, private source bytes, agent prompt or live credentials are read by the App Map. Evidence only concerns synthetic receipts and declared structure in this test.

A known attempt without an authorized receipt does not prove that it ran, and a provider acknowledgement is not exactly-once proof. A retained older projection is labelled stale even when the older version later becomes the active release again under a new generation.

**Open source location** resolves the selected declaration against the current generation, the displayed structure digest, and the generation's frozen source evidence. It opens an in-viewer location with the portable file and exact line range, and may show one of the fixture's pre-approved authored purpose lines. It never returns raw YAML. Draft, mismatched, stale, unknown, and noncurrent source requests cannot open that location.

**Compare revisions** compares the checked hourly baseline and one-minute draft without selecting either. It shows the actual current schedule separately, tied to its installed generation, release, and assembly. The two candidates have distinct source digests even though their base application version is unchanged.
