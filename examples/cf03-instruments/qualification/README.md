# CF03 Stage 06 independent installed product qualification

This harness does not change the VICT source, application fixtures, publication membership, or any environment outside its own temporary external app folders. It verifies the minimal VICT package closure of two installed products. The browser, npm cache, and framework build are explicit local prerequisites; no registry publication or GitHub action occurs.

## Reproduce

1. From a clean and fully built framework tree, pass the frozen SHA on the first command. Node and npm should match the framework's locked toolchain. The npm cache must contain body bytes for the accepted lock's integrity hashes, but does not need registry packuments.
2. Copy this proof directory to a fresh external output directory first, then run there. Do not put generated evidence or archives inside the frozen checkout.

```sh
CF03_REQUIRE_SHA=<built-clean-Git-SHA> node prepare-installs.mjs /path/to/built-vict . /path/to/exact/npm-cache
CF03_CHROMIUM=/path/to/chromium node verify-calibration-installed.mjs > calibration-browser.log
CF03_CHROMIUM=/path/to/chromium bash verify-shift-installed.sh > shift-browser-flow.log
```

`prepare-installs.mjs` packs only each app's recursive VICT dependency set, reads exact tarball metadata, hydrates the local lock using pinned external integrity records, runs `npm ci --offline --ignore-scripts` with no workspace links, and validates every installed tarball file except npm's manifest (compares the manifest's version and the tarball's lock integrity separately). `package-proof.json` records candidate tree, locks, every package SHA-256 and package integrity. Private packages, if encountered, are labelled **private-local-only** and cannot earn published-set readiness from this harness. The clean-check guard is opt-in for development exploration but required for a final exact candidate result.

## Two product lanes

- **Calibration Bench**: generated into an empty external directory via `vict-scaffold composite scaffold`. Starts through its generated own `npm start`; uses VICT stock form and navigation. The browser result is cross-checked against the installed form → action binding and compiler application version. The viewer is denied, malformed input cannot save, and restarting the installed process preserves the acknowledged SQLite note.
- **Shift Desk**: independent external app folders contain a copy of the ordinary app declarations, trusted fixture adapters, and probes, not copies of framework source. Stock form and navigation work and a viewer cannot save. The authenticated UTC scheduler dispatches only to the selected workflow, then verifies actual governed offline Mastra tool receipts and durable rows. It exercises denial of a browser scheduler attempt, out-of-envelope tool request with zero invocations, YAML-only behavior change, unsupported and missing-provider candidates, rollback, fresh process retention and replay refusal.

The fixture scheduler is durable at-most-once admission, not guarantee of delivery if a process dies after the occurrence claim and before dispatch. Proof-only session selectors and clocks are synthetic and imply no production authentication or authorization. No Quellight data or provider credentials are used.
