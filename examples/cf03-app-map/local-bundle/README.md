# CF03 Stage 06: local packaged App Map proof

This harness packages the **actual existing App Map example** as a local, private application archive; it does not add packages to the framework's release set or certify a hosted service. It builds the exact client via Vite and the exact fixture via the Svelte SSR build. The generated loopback Node adapter instantiates the original Vite fixture middleware without serving development modules or source. Static serving is limited to the emitted entry and asset files. The original Chromium proof is copied unchanged, separated from the installed app.

Qualification assumes Node 24, npm 11, the source checkout's exact locked prerequisites already installed and built (contracts, UI, SDK, kernel, runtime, store-sqlite, control, store-postgres, Mastra, hosted, appdata-sqlite, application, scaffolder). On the currently verified Linux x64 system pass an available Chromium executable:

```sh
CF03_CHROMIUM=/tmp/chromium bash qualify.sh /path/to/frozen/tree /path/to/new-proof
```

The three loopback ports are configurable via `CF03_MAP_PORT`, `CF03_MAP_PROOF_PORT` and `CF03_MAP_CDP_PORT`. The harness hashes the local tarball and archive member list, verifies the installed runtime closure against the build's lockfile versions, uses a fresh external directory and cache with `npm install --offline --omit=dev --ignore-scripts`, rejects non-bin symlinks and installed VICT workspace packages, and starts the installed bin. Temporary random proof keys are exclusive to the synthetic fixture and not packaged. No local actual-application data, personal credentials, external service access, package publication or production deployment is needed. This proves the local artifact on the tested OS/architecture, not macOS/Windows portability or a reinstall of separately published private packages.

Pass is a successful unmodified Chromium proof with selected structure/revision/source/schedule and receipt authority boundaries, plus the same six cards and five routed connections in the UI-only example and embedded Designer comparison lane. Evidence includes the source SHA/status at build, lock digest/exact runtime inventory, archive digest/inventory, clean install/browser logs and screenshots. Retain the manifest and proof outputs rather than committing the archive, installed dependency trees or npm caches.
