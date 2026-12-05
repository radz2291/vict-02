# CF02 Stage 2C: Scaffold and playbooks

The builder can discover two distinct contracts locally. A **playbook** expands versioned parameters into ordinary VICT Application and Resource Definitions. A **host lane** decides how to run an app. Selecting either does not create authority to install, publish, activate or edit an existing app.

## Discovery and expansion

- `vict-scaffold catalog` shows the portable playbook catalog and the supported host-lane catalog as separate JSON objects. The existing Builder Kit capability catalog remains unchanged; capabilities and authoring presets are different things.
- `vict-scaffold playbook <request.json>` uses the same `compileApplication` entry as normal application authoring. It prints the generated declarations, the compiler's application version, and SHA-256 digests of the normalized request and declaration. It does not load a renderer, write files, invoke capabilities or access an installation.
- The supported contract is `vict.application.playbook-request@1`, `routed-workspace@1`. Parameters identify the app, revision and name. Ordered pages explicitly name paths and screens, regions explicitly name layout placement, and their ordered `text` and `register` blocks define content and reads. Register emits an ordinary resource, view, query action, table and caption. It creates no write action or grants.
- Unknown playbook versions and non-data input are refused. Paths, types, required members and input sizes are bounded. Duplicate routes and other semantic collisions are refused by the existing compiler. No host, layout engine, arbitrary code, expression execution, component selection or implicit state is added to the playbook wire format.

Example request:

```json
{
  "schema": "vict.application.playbook-request@1",
  "playbookId": "routed-workspace",
  "playbookVersion": "1",
  "parameters": {
    "appId": "app.field-journal",
    "revision": "1",
    "name": "Field Journal",
    "pages": [
      {
        "id": "home",
        "path": "/",
        "title": "Journal",
        "regions": [
          {
            "name": "main",
            "blocks": [{ "kind": "text", "id": "intro", "content": "Opening note" }]
          }
        ]
      }
    ]
  }
}
```

## Host selection and materialization

```text
vict-scaffold <absolute-target-dir> "Field Journal" --release-set pins.json --host sveltekit-sqlite@1 --playbook request.json
```

The only supported lane is SvelteKit with the actual `@victframework/ui-svelte` renderer and SQLite application data. The explicit lane requires pins for the existing VICT host package set (exact versions or explicitly selected local tarballs; verify tarball integrity separately). It can generate the default starter or materialize a playbook. The latter substitutes only the **initial** author-owned definition in the same existing generic host writer; the host uses the same compiler on application startup. No second project writer or application runtime is introduced.

Existing positional scaffolder calls without a playbook retain the legacy SvelteKit lane. Real HTTP testing exposed and this change fixes a pre-existing compiled-starter error: the chart referenced a quantity field absent from its resource and view. Existing trees are not migrated; a differing generated or author-owned file still causes a conflict. The new compositional path cannot silently choose a host for a playbook. A conflicting edited file or nested junction refuses generation; identical existing files are not rewritten. File creation is exclusive. As with the existing writer, use a locally controlled directory; no fully transactional, adversarial filesystem guarantee is claimed.

## Proof contract

The retained Stage 2C fixture exercises:

1. Unedited default scaffold, independent of playbook support.
2. Single-screen editorial playbook, with portable text and no resources.
3. Two-route inventory playbook, with portable view, query, and SQLite-backed rendering of a seeded synthetic row.

Each app is built with the supported adapter and visited through an actual localhost HTTP request. The inventory separately exercises the declared query. This qualifies the observed SvelteKit lane only, not rendering on another host, installation wiring, publication, or the governed release path.
