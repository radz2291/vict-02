# CF03 Stage 05 Briefing and Trace proof

Run against the compatible repository package set, after building hosted prerequisites, Application, and the packages used by the existing Shift Desk/App Map fixtures:

```sh
node examples/cf03-instruments/inspection.mjs > inspection-evidence.json
CF03_CHROMIUM=/path/to/chromium bash examples/cf03-shift-desk/verify-browser.sh
```

The inspection runner uses the Stage 04 host fixture and native Shift Desk app. It opens only a local fixture control server, using isolated temporary SQLite data and distinct ephemeral credentials. The ordinary browser check exercises the current route, form, persisted edit and denial independently through the qualified frontend. No inspection command issues either action.

Use `readAppInspectorBriefing({ state: 'allowed', model })` or `readAppInspectorTrace({ state: 'allowed', model }, exactKey, { direction, depth, nodes, edges })` from `@victframework/application`. The caller must acquire access and a freshly revalidated `projectAppInspector` model in process. A detached JSON snapshot cannot certify a current installation. Use `vict briefing <snapshot.json> --json` and `vict trace <snapshot.json> <exactKey> <upstream|downstream> --depth 6 --nodes 64 --edges 96 --json` for detached strict @1 inspection. Neither interface grants action, draft, deployment or receipt permissions.

The available result names the serving generation, release, exact application and structure versions and selected assembly. It explains Shift Desk through actually authored action purposes and exact portable locations; it does not invent prose for an unauthored app-level purpose. It inventories the ten description domains and exposes their evidence gaps, including opaque host endings. A declared trigger, capability or agent binding is not an observed run. The proof reads direct mutation acknowledgment and completed scheduled attempt with uncertain effect through the separately authorized receipt lane, then verifies receipt IDs, fixture secrets, filesystem roots and record contents are absent from instrument output.
