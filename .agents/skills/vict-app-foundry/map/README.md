# Inspect an installed app

Start with the supported VICT CLI briefing and trace commands in [Verified tools](../references/tooling.md). Use the exact release description, not a plan built from screenshots or a description of a different install.

A read-only local viewer bridge is included here. It requires an explicitly supplied, compatible App Map web build (the folder containing its index.html). The skill does not ship that build. If it is unavailable, deliver the native briefing and trace and state the browser viewer gap. Do not substitute a mock viewer.

```text
node <skill-root>/map/installed-map.mjs <safe-installed-description.json> --viewer <app-map-web-build>
node <skill-root>/map/installed-map.mjs --native http://127.0.0.1:PORT/__governed/description --viewer <app-map-web-build>
```

A file is historical evidence; a validated loopback endpoint can describe a running install. The bridge does not run app actions. It does not prove facts outside the description's coverage. Keep internal locators, opaque hosts, distinct scoped references, and evidence freshness visible. See [source-connected inspection](../references/source-designer.md) for the different compile-time view.
