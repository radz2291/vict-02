# Verified VICT tools

Source: [CF02 development guide at the reviewed public merge](https://github.com/radz2291/vict-02/blob/0883b6b3a1434af5d1820071b31efddad77162ee/docs/CF02-DEVELOPMENT.md), [CLI command table](https://github.com/radz2291/vict-02/blob/0883b6b3a1434af5d1820071b31efddad77162ee/packages/cli/src/commands.ts), and [Stage 2 proof boundaries](https://github.com/radz2291/vict-02/blob/0883b6b3a1434af5d1820071b31efddad77162ee/docs/architecture/CF02-STAGE-02.md). Trust the tool version and exact files you tested, not a matching package label.

For current framework-native tools, read the generated [tool contract](tool-contract.json) from the same checkout. It validates facts supplied by the built tools, not a hand-maintained list of every VICT control. Run native catalog and discovery on your exact checkout and app-selected adapter: resolvable is not installed or registered. The earlier CF02 pin below is only the historical compatibility lane, never the default VICT version for a new app.

## Get the tools without changing the app

- **Current exact checkout:** use the app’s pinned revision in an isolated checkout; install its lockfile and build the documented tool packages. Do not reuse an unrelated published package version because the name matches.
- **Historical CF02 qualification:** from an isolated, clean clone pinned to `0883b6b3a1434af5d1820071b31efddad77162ee`, on Node 22.13+ with the required npm cache, run `npm ci --ignore-scripts`. Run `npm run verify:cf02-dev -- --source-sha <full-HEAD> --output-dir <new-absolute-dir>`. Run it from the checkout root and keep its verified vendor set and receipt together. The verifier builds from source, packages locally and installs the exact bytes in the output directory.
- The skill does not ship the framework, external app snapshots, tarballs, or credentials. Use explicit paths to already verified inputs. Use the selected checkout and exact package-set receipts for new qualifications. Do not add guessed UI packages from a registry where only locally packed bytes were qualified.

## Inspect and discover (read-only)

On PowerShell 7.3+, use the wrapper shipped with this skill. Run each invocation in a child `pwsh` or from a script that expects its exit code.

~~~powershell
$tool = '<skill-root>/scripts/vict-tool.ps1'
$kit = '<verified-installed-kit-root>'
$snapshot = '<safe-installed-description.json>'

pwsh -NoProfile -File $tool catalog -ToolRoot $kit
pwsh -NoProfile -File $tool briefing -ToolRoot $kit -Snapshot $snapshot
~~~

Use an exact entry point key from briefing output, not a name or guessed path. With PowerShell 7.3 or newer, pass the key as a single string:

~~~powershell
$key = '["app.review-desk","action","app","act.approve"]'
pwsh -NoProfile -File $tool trace -ToolRoot $kit -Snapshot $snapshot -Key $key -Direction downstream
~~~

`playbook -ToolRoot $kit -Request <request.json>` expands the playbook to application/resource definitions and digest/compiler identities without creating an app. `catalog` emits host and playbook catalogs independently. The wrapper refuses writes by exposing only four read-only commands; it is not a sandbox for untrusted node distributions or arbitrary installed package bytes. It takes local files; do not feed raw databases, provider state, credentials, or arbitrary/private exports.

The briefing/trace binaries are `node <kit>/node_modules/@victframework/cli/bin/vict.mjs briefing <snapshot> --json` and `node <kit>/node_modules/@victframework/cli/bin/vict.mjs trace <snapshot> <structural-key> downstream --json`; `upstream` is also supported, with native optional `--depth`, `--nodes`, and `--edges` bounds. No endpoint or credentials required. An installed description can still have unknown freshness. Compare the exact release/activation against a separately authorized selected-release read before relying on it as current. Keep opaque stops visible. Review Desk's action trace lists its declared input and read capability, not a connection to the approval workflow. Trace the approval workflow separately; tracing the explicit action-host node reports an opaque boundary. Do not draw the missing edge. The reminder's timer-to-workflow relation is also not exposed by the existing inspector.

For exact trusted inspection of a CF03-native host, use the public `readAppInspectorBriefing` / `readAppInspectorTrace` SDK with its authorized App Map projection. The installed schedule/agent assembly and authored source are available there only when the host attests them. Do not pass the enriched projection to the detached strict `@1` CLI or use it as a receipt grant. The local proof is `examples/cf03-instruments/inspection.mjs`.

## New app: scaffold, then run the actual native UI

1. Run `vict-scaffold catalog` and choose the supported host and, optionally, a playbook. `routed-workspace@1` is data-only: ordered pages, ordered regions, text and read-only register blocks. `vict-scaffold playbook <request.json>` validates and emits declarations without writing files. This preset does not emit write grants or workflows.
2. After clearing the app scope, reserve a **new**, absolute destination. With `vict-scaffold` resolved to the verified binary, run:

   ~~~powershell
   vict-scaffold "<new-absolute-directory>" "My App" --release-set "<host-pins.json>" --host sveltekit-sqlite@1 --playbook "<request.json>"
   ~~~

   A new or empty folder using the qualified routed-workspace playbook on the verified SvelteKit/SQLite host defaults to modular YAML when its exact release-set file also pins `@victframework/scaffolder`. No extra flag is needed. Use `--declaration ts` to choose TypeScript explicitly; an existing TypeScript app stays TypeScript. The generated route modules are the source; use this lane for navigation and reads, not for governed writes. For an app that needs a governed effect, choose a qualified native assembly and the composite tool, with explicit VICT contracts and exact activation. Omit `--playbook` for the legacy TypeScript starter. Match the app name to the request. The release-set is the exact complete host package set (including the renderer), pinned to verified versions or tarballs. The 11-package headless kit alone is not enough. Windows: if npm shell shims fail, invoke the actual Node entries directly, including `node <kit>/node_modules/@victframework/scaffolder/dist/cli.js`. Do not force overwrites or bypass conflicts/junction rejection.
3. Follow the generated app's instructions, install its own verified dependencies, build and serve on loopback, and exercise the compiled declaration in a browser. The source proof uses direct Node entries for `@sveltejs/kit/svelte-kit.js sync`, `vite/bin/vite.js build`, and `build/index.js`, not registry shims. The compiler and the actual renderer both have to run. Inspect the browser control and behavior against the exact app package and declaration.
4. Source qualification: from a writable disposable checkout with built workspace packages, use `node node_modules/vitest/vitest.mjs run --project unit packages/scaffolder/test/stage2-playbooks.test.ts`. It covers the unedited scaffold, editorial text, and SQLite inventory read over real SSR. It does not qualify a new app's own write/auth behavior. From `examples/application-proof`, use `node ../../node_modules/vitest/vitest.mjs run --config vitest.cf02-verified.config.mts`. From checkout root, use `node node_modules/vitest/vitest.mjs run --project unit examples/review-desk/test`. Set `CF02_BROWSER_EXECUTABLE` to an installed test Chromium for real browser cases. These suites create temp outputs, SQLite and/or ports; do not run in production or a read-only checkout.

## Existing app or governed activation

Only use commands supported by the actual authenticated host. Mutation is intentionally not exposed by the read-only wrapper. The `vict` CLI uses a verified role-specific `VICT_ENDPOINT` and `VICT_TOKEN`; keep tokens out of arguments, logs, evidence and handoffs. Never use production as a disposable fixture.

1. Get safe installed artifact and briefing/trace; corroborate with `vict release selected --applicationId <app> --json` and `vict release selections --applicationId <app> --json`. Use the selected revision in the exact proposal.
2. On an opted-in host use `vict draft propose <structuralKey> <zeroBasedPosition>` for reorder, or `vict draft bind <structuralKey> <allowlistedRevision>` for supported binding edits. Use `vict draft check <handle>` then `vict draft apply <handle>`. Draft apply writes only a checked draft; neither installs nor approves it, and there is no generic new capability upload path in these commands.
3. An authorized installer stages the immutable exact candidate required by that host. Use `vict changeset propose --file <payload.json>`; `vict changeset check <id> --kind validation` and `vict changeset check <id> --kind simulation`; attach records based on the actual run IDs with `vict changeset evidence <id> --file <run-linked-evidence.json>`. Test the candidate behavior, not just schema validity.
4. A separate approver uses `vict changeset decide <id> --decision approved` when authorized; a permitted installer uses `vict changeset commit <id> --key <idempotency-key>`. Verify `vict changeset get <id>`, selected release/history, and actual behavior. Reuse the same key for exact retries. Do not manufacture evidence/permission or substitute direct selection for this approved flow.
5. Direct `release select` and `activation select` are separate commands, not the above governance flow. Both require role scope, `--expectedRevision`, a non-mutating `--prepare`, then explicit `--confirm <receiptId> --key <idempotency-key>` for that exact operation. Release selection controls an app; graph activation selection controls a graph. Verify the corresponding selected identity after approved action. Where any step is unavailable, stop at the last demonstrated boundary.

For the exercised Operator procedure, see `examples/cf03-instruments/operator.md` in the same framework checkout. If a capability binding is unresolved, stop before creating a release; if a registered dependency fails during an actual run, trace the run and compare exact binding/revision first. The bounded recovery examples in `examples/cf03-instruments/healer.md` use native runtime and the separately scoped ChangeSet lifecycle. There is no generic `vict healer` command and an application runtime failure never authorizes the agent to select a repair itself.

For governance examples, use the public synthetic fixtures and documentation from the selected checkout, not evidence from another install.
