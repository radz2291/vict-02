# Independent Scaffold proof: Calibration Bench

Start from a clean directory. The brief is to use an editable optics bench record for one technician observation, plus a separate reference procedure. The adapter contains only exact contract parsers; the product's routes, text, form, mutation target, resource, and required permission are declared in two generated YAML modules. The local technician and viewer identities are synthetic, loopback-only examples, not production accounts.

The generator invokes the installed public `vict-scaffold composite scaffold` and verifies the result with `composite check --source-evidence`. It emits application-owned `bindings.mjs`, `host.mjs`, stock renderer mount, browser entry and `vite.config.mjs`, and an exact-pinned package manifest with `npm start`. No emitted file refers to Shift Desk, a repository, or a fixture path. The only external dependencies at runtime are those listed in the manifest, installed normally or supplied by an exact installed package set. The startup code composes VICT's native host, renderer, and SQLite data adapter; it does not implement a second dispatcher/release engine.

```sh
local_output=$(mktemp -d)
node examples/cf03-instruments/authoring/scaffold-calibration.mjs "$local_output" /path/to/exact-pins.json
cd "$local_output"
# Install from the matching VICT package set, then:
npm start
```

The exact pins JSON is a package-name-to-version map for the five VICT runtime/authoring packages plus Svelte, Vite and its Svelte plugin. For local qualification, derive those pinned versions from the compatible installed set and pass the same installed package root to the verifier. The verifier tests a clean target without fetching different registry versions:

```sh
CF03_CHROMIUM=/path/to/chromium node examples/cf03-instruments/authoring/verify-calibration.mjs \
  /path/to/exact-pins.json /path/to/compatible/node_modules
```

It launches the generated app with `npm start` from its own directory, uses real Chromium to save on the stock form and navigate to Procedure, verifies the exact deployed native release and the installed form-to-action relation, refuses unauthorized and malformed edits, and restarts the app against the same database. It does not demonstrate that all declarations can run without supplying their own exact specialist bindings.
