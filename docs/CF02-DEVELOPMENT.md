# CF02 development candidate

Use this source to start a **new local development project** or evaluate the framework with disposable data. The installed consumer check deliberately uses local tarballs pinned to an exact Git commit. This is not an npm release or permission to upgrade a live app.

## Pick a starting point

- **New app:** choose the native application and graph declarations. Start with the small [Summarize proof](../examples/application-proof/) for a UI action, or the [Review Desk proof](../examples/review-desk/) for a guarded write and scheduled work. Keep the app declaration, specialist code, release identities, and records separate.
- **Existing app:** do not copy in the example host or replace installed packages blindly. First capture the actual installed release and its activation, keep an independent backup, and try the exact package set against synthetic data or a private, authorized test instance. Qualify a rollback before any live cutover.
- **Local storage:** use SQLite in the first development slice. The recovered hosted/PostgreSQL and Mastra learning source is retained, but the optional integrations need their own package and deployment checks before adoption. No hosted configuration or provider key is required for the local install below.

## Reproduce the isolated install

From an exact checkout of this PR, use Node 22 (22.13+), npm with a populated dependency cache, and the verified source commit. Install the workspace dependencies normally first. Then run the separate consumer proof from the repository root:

```powershell
npm ci --ignore-scripts
$source = git rev-parse HEAD
$destination = Join-Path $env:TEMP ("vict-cf02-dev-" + $source.Substring(0, 8))
npm run verify:cf02-dev -- --source-sha $source --output-dir $destination
```

The verifier builds and packs the required local framework packages, installs them in a fresh project outside this checkout, and checks the installed bytes and working behavior. The output contains the pinned vendor set and an install receipt; use that exact set rather than fetching a registry package with the same development version label. Do not commit the archives or an installed dependency tree.

## Working boundaries

- A declaration can select and order installed functionality. Review Desk proves a guarded approval, scheduled recovery, and one compatible change. It does not establish all app types, all time zones, or multi-host release cutover.
- The inspector describes what is vouched for by its sources. If a host or scheduler does not expose a trustworthy trigger link, it shows that gap instead of inferring one. Inspection grants no write or runtime access.
- Preserve package licenses and attribution, including Mastra's `LICENSE` and `NOTICE`. Publish to npm only through the repository's separate, authorized release process.
- Historical private app packs, logs and evidence are not included in this development branch. The isolated Healer case requires a separately authorized fixture; it does not fetch a real app or production data.

See [Stage 1](architecture/CF02-STAGE-01.md), [Stage 2](architecture/CF02-STAGE-02.md), [Stage 3](architecture/CF02-STAGE-03.md), and [Stage 4](architecture/CF02-STAGE-04.md) for scope and evidence contracts.
