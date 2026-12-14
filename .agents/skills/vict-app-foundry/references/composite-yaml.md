# Composite YAML authoring

Prefer this lane for qualified new apps. Qualification means the exact tool set, renderer and host cover the required user journey, with a real browser run and installed proof where the app claims governed behavior. Use another supported path and state the practical gap if the required coverage is unavailable. Existing TypeScript apps stay supported and are not moved solely to match the default.

Use a verified checkout of the target revision. Confirm that its scaffolder exposes the composite commands before relying on this lane. Use the actual framework CLI and public UI renderer, not an app-specific parser or a borrowed trial app.

```text
node <framework>/packages/scaffolder/dist/cli.js composite catalog <app-root> <trusted-local-adapter.mjs>
node <framework>/packages/scaffolder/dist/cli.js composite scaffold <app-root> <trusted-local-adapter.mjs> <request.json>
node <framework>/packages/scaffolder/dist/cli.js composite wire <app-root> <trusted-local-adapter.mjs> <request.json>
node <framework>/packages/scaffolder/dist/cli.js composite check <app-root> <trusted-local-adapter.mjs>
```

The app root must exist. The trusted adapter is local executable code you own. Export `nativeOptions` as the input normally supplied to VICT's application compiler (except the declaration, UI documents and fields which are owned by YAML). Use real catalog descriptors from the selected renderer closure, contract metadata including IDs/revisions, and declared host capability references. Optionally export `descriptors` to list the exact catalog selected. Linking never grants authority.

For `scaffold`, provide a JSON object with `app` (manifest) and `fragments` as an array of two-item arrays: `[["declarations/inbox.yaml", {"id":"inbox"}]]`. Not an array of `{file, fragment}` objects; that shape is used by `add-module`, not `scaffold`. The manifest shape is `{format:"vict-composite@1",app:{id,name,revision,composition},modules:[...]}`; use native VICT application composition fields, for example `{navigation:"sidebar",responsive:{navigationAt:"small"}}`. Module objects have `id` and optional `routes`, `screens`, `documents`, `actions`, and `viewFields`. These use native VICT shapes, not a parallel component or workflow language. Decide feature ownership from the actual journey. Requests are tooling inputs, not a second editable application. The generated YAML is the source.

For `wire` use `{module,document,node,action,input,label?,replace?}`. Here `module` is the module's declared `id` (such as `inbox`), not its filename. It wires a stock DocumentHost Button's `press` to a named action. A built-in VitApp form declares its own `forms[].submitActionId`; use that native binding in the scaffold request instead of forcing it through the Button command. Supply native input binding values, such as `{type:"literal",value:"example"}` for static input; use native binding shapes for dynamic values, and test the actual UI. Set `replace:true` only for an intentional change. For a different supported control/event use the native document shape in scaffold input; don't disguise an unsupported event or hand-write a parallel dispatch. Record unsupported scope. The CLI validates before writing and emits a source location for missing actions; installed source locations are separate, exact revision-bound evidence, not inferred from the wiring request.

The host must compile the same YAML at boot. It can import `checked(root,nativeOptions)` from the built scaffolder `dist/composite.js` (package export `@victframework/scaffolder/composite` when the candidate is installed) for the native plan; do not maintain a shadow TS declaration. Render through native DocumentHost, register action contracts/permissions and keep business logic in TypeScript, and verify receipts and data through the real app. Capture catalog, scaffold, wire and check output, including which files/connection they authored; demonstrate one rejected link or input and the unchanged working result. A validator run after free-writing YAML is not tool-led authoring.

## Discover beyond the app before choosing controls

For any new or changed UI, first search the selected framework's UI packages by the interaction the user needs, without requiring an exact component name. Run:

```text
node <framework>/packages/scaffolder/dist/cli.js composite discover <app-root> <framework-root> "<interaction words>" [trusted-local-adapter.mjs]
```

Treat `catalog` as only the app's selected descriptors, not the set VICT offers. `discover` lists package families, public authoring entry points and source matches, marking selected, resolvable but not selected, or framework-source only. These are leads, not coverage guarantees or compatibility proof. Follow the relevant family docs/authoring export even if the search returns no match. Read its revisioned props and events and test the stock candidate in the actual compiler and renderer before creating a wrapper. If the installed package is not available on this supported baseline, or the stock candidate fails a required behavior, record the exact attempt and proof. An untested fallback does not pass Foundry UI qualification.

## Grow an existing app

Do not re-scaffold an existing declaration. Use `node <framework>/packages/scaffolder/dist/cli.js composite add-module <app-root> <trusted-local-adapter.mjs> <request.json>`, with `{file:"declarations/<feature>.yaml",fragment:{id,...}}`. The same compiler checks the whole candidate; the module is installed before the manifest points to it. Invalid candidates leave existing modules unchanged. A real evolution test includes a named cross-module connection, the original flow and data intact, and restart proof. Use TypeScript for new domain/capability handlers; do not churn working .mjs merely to match the target. There is no requirement to have a separate app-owned adapter, host, or extension file when a qualified shared host covers it. Do not label an app as qualified before an independent product test confirms it.

## Keep purpose and source evidence separate from behavior

For a qualified object declared by the same feature module, add a short author-readable statement in that module's `purposes` map. Use its exact key, such as `action:chat.send` or `node:chat.shared@1/send`. Describe the purpose; do not put private data, secrets, or operational payloads here. The statement is authored guidance, not an implementation, a permission, or proof the action ran.

For local authoring inspection, add `--source-evidence` after the adapter in `composite check`. The opt-in record binds portable source spans and file digests to the compiled application version. Text and location changes alone do not change that version; text consumed by a rendered document can. The default `check` remains the legacy command shape. The installed description and authorized runtime receipts are separate contracts; do not attach local authoring records to a published or running endpoint.

If a module has more than one revision of a UI document, include the exact `documentRevision` alongside `document` in a `wire` request. A revision-less request is allowed only if it resolves unambiguously. A node source alias without revision is emitted only for an unambiguous source; otherwise use the versioned key. Do not select the first match or repair a guessed target.

## Compose the bounded native app proof

For an independently exercised Scaffold and Playbook route, see `examples/cf03-instruments/authoring/README.md` in the same framework checkout. The venue proof uses a named, already registered mutation/agent recipe; do not rename its labels and imply it implements new product behavior. For a new specialist, declare what it does and its contract, implement the effect behind the registered adapter, and reuse the VICT host/runtime entry and receipts. Keep approval and installation out of the handoff screen.

For the Stage 03 lane, see the repository's `examples/cf03-shift-desk/README.md`. Its two source modules declare the route, screen, native view/form, resources and mutation together with exact registry references, one workflow, one agent profile and a bounded UTC schedule. Run the actual composite checker, select an assembly on the native host, then exercise the normal UI and trusted scheduler paths. Compiling a declaration does not select it or grant the declared permissions.

Use the same compiled application plan, exact registered runtime activation, live compiled agent profile, and scheduler producer when preparing the native mount. Keep contract shape metadata distinct from live trusted parser objects. The v3 application digest does not cover schedules or profiles: compare the selected assembly identity and its exact component revisions as well. A deployed-looking plan or declarative schedule is not a run receipt. Do not take permissions from browser fields or invent a fallback adapter, alternate dispatcher, or application-owned shadow schema.
