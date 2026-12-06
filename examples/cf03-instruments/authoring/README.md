# Scaffold and Playbooks | CF03 Stage 05

Both proofs start from structured product briefs and invoke the public CLI. A request is tooling input, not another editable copy of the app. The outputs are ordinary `app.yaml` and feature modules; no handwritten fixture YAML is copied to their destinations. Use the repository's locked Node 24 and exact installed development artifacts.

## Scaffold: Venue Reset

```sh
CF03_CHROMIUM=/path/to/chromium node examples/cf03-instruments/authoring/verify-venue.mjs
```

The brief: venue staff need a room-condition form and a follow-up view for the next crew. The request generator reuses the registered Stage 03 mutation and follow-up specialists as a trusted binding recipe. It assembles new app identity, two feature modules, native views/forms/routes and authored intent; it invokes `vict-scaffold composite scaffold <empty-dir> <trusted-adapter> <request.json>`, then `composite check … --source-evidence`. The output includes exact startup configuration for the native host. To generate and retain a copy:

```sh
dir=$(mktemp -d)
node examples/cf03-instruments/authoring/scaffold-venue.mjs "$dir"
CF03_SHIFT_SOURCE_ROOT="$dir" CF03_SHIFT_DATA_DIR="$dir/.data" \
  node_modules/.bin/vite --config examples/cf03-shift-desk/vite.config.ts
```

Open `http://127.0.0.1:5273/desk/current`, choose Editor, use the stock form and follow the nav to Crew Follow-ups. The verifier uses Chromium with the same entry points, compares the Save receipt and compiled YAML application version to the actual native installed artifact at `/api/structure`, and closes/reopens the host against the same SQLite data. This scaffold run is qualified for the registered recipe, not for arbitrary new specialist behavior. The installed artifact and local source digest remain distinct.

## Playbooks: two products from one repeated read-only pattern

```sh
CF03_CHROMIUM=/path/to/chromium node examples/cf03-instruments/authoring/verify-playbook.mjs
```

Use the existing `routed-workspace@1` for native navigation into a read-only register. It was already proven on real routed workspace and inventory hosts in `packages/scaffolder/test/stage2-playbooks.test.ts`. This proof supplies two new parameter sets: Festival Press Desk and Field Repairs. Discover the exact package pins with `vict-scaffold catalog`; independently expand portable declarations with `vict-scaffold playbook <request.json>`. The upgraded runnable YAML lane is:

```sh
vict-scaffold <clean-dir> <app-name> --release-set <pins.json> \
  --host sveltekit-sqlite@1 --playbook <request.json> --declaration yaml --json
```

Include the exact compatible `@victframework/scaffolder` in the pins because the generated server reads the application through its public composite compiler. The flag is opt-in on this host; existing TS generation and projects are unchanged. It is not a generic workflow/agent host, and does not prove a governed release by itself.

The verifier compiles each generated module, starts the stock SvelteKit/SQLite host, navigates the UI with Chromium and reads a different SQLite row through its exact declared action. A fixture seed writes data before startup; the playbook itself registers no mutation or authority. An unbound attempt remains refused, and adding unauthorized parameters cannot create a target directory. Generated files stay in a dedicated proof directory; the repository is not rewritten.
