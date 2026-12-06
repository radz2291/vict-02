# Shift Desk | CF03 Stage 03 executable proof

A synthetic shift desk. The editor updates one desk record on the stock VICT screen. A separately authenticated UTC clock starts the selected workflow; its governed offline agent can read the desk, then the workflow records a follow-up that the stock VICT table can show. No model account, hosted service, or real shift data is involved.

## Run and inspect

From the repository root, using the repository's locked Node 24 version and installed workspace dependencies:

```sh
npm run build:hosted
npm run build -w @victframework/appdata-sqlite -w @victframework/application -w @victframework/scaffolder
node --import tsx packages/scaffolder/dist/cli.js composite check examples/cf03-shift-desk examples/cf03-shift-desk/contracts.ts --source-evidence
node examples/cf03-shift-desk/verify-flow.mjs
node examples/cf03-shift-desk/verify-agent.mjs
CF03_CHROMIUM=/path/to/chromium bash examples/cf03-shift-desk/verify-browser.sh
```

Open the normal app with `node_modules/.bin/vite --config examples/cf03-shift-desk/vite.config.ts` at <http://127.0.0.1:5273/desk/current>. Choose **Editor**, edit **Desk status**, click **Save**, and reload. **Follow-ups** opens the declared table at `/reminders`; selecting **Viewer** tests the denied write. The defaults isolate data in a temporary directory; set `CF03_SHIFT_DATA_DIR` to a dedicated scratch directory to inspect the same records after a restart. To start an actual local UTC clock, use `CF03_SHIFT_AUTOTICK=1` (without a proof key); the original declaration schedules the next hourly boundary.

The deterministic verifier launches a separate real Vite process on port 5274 (override with `CF03_VERIFY_PORT`) and controls time through an isolated bearer-key proof transport. It submits the same normal `/api/actions` request as the renderer. The scheduler is a different principal and entry point: `POST /api/internal/tick` with the selected generation, exact schedule ID/revision, and canonical UTC occurrence. It is not callable by choosing either browser role. Proof-only time, candidate selection, and restricted agent receipt inspection are available only when the local process is intentionally started with a fixture key. These transport identities are synthetic, not a production authentication model.

## What to verify

| Domain | Source and effective selection | Ordinary path and evidence |
| --- | --- | --- |
| UI | `desk.yaml`, `follow-up.yaml`; routes `shift.desk-record` and `shift.reminders` | Chromium: stock form on `/desk/current`, direct Save, nav to stock follow-ups view, reload, and viewer denial. No feature-specific UI controls. |
| Actions | `shift.edit-desk@1`, `shift.run-follow-up@1` | Native dispatcher records the exact selected generation, release, action and safe effect status in both receipts. |
| Resources / views / forms | `shift_desk@1`, `shift_reminders@1`, `shift.form`, `shift.reminder-view` | Real SQLite update and keyed create; read through the renderer's desk and table data. Reopen against the same SQLite file to verify both. |
| Contracts | Exact authored references, backed by branded parsers in `contracts.ts` and `agent.ts` | Invalid numeric desk status returns `NATIVE_CONTRACT_REJECTED`; successful direct and scheduled calls pass live parser checks. |
| Workflows | Authored graph in `follow-up.yaml`; native activation selected by release | Tick receipt carries actual run/graph/activation identity; `/api/structure` returns the installed, not authored, native projection. |
| Capabilities | Exact workflow and tool references in `follow-up.yaml`; registered in the trusted composition | Follow-up capability actually writes the keyed SQLite row, and the native agent tool has its own completed invocation receipt. |
| Agents | Declared exact workflow agent and adapter/profile pins in `follow-up.yaml` | Actual offline turn and `shift.read-desk@1` completed invocation match selected profile; separate `verify-agent.mjs` shows a real out-of-envelope model request receives no tool effect. |
| Triggers | `shift.follow-up-timer@1`, exact producer and duration in YAML | Real native clock entry point with durable unique occurrence key; out-of-window, stale-generation, and replay refused. |
| Authority | Native desk mutation permissions, schedule permission, exact capability/tool envelopes | Viewer denied the edit; editor cannot invoke the scheduler or the scheduled action; separately bound clock admitted the scheduled action. |

`verify-flow.mjs` changes only an in-memory copy of the YAML schedule from 3600 to 60 seconds, holding the specialist code, persistent database, and base application version fixed. Neither an unsupported trigger nor an unregistered capability revision can replace the active selection. The supported change accepts the next minute that the original refused. Switching back selects the original assembly under a fresh generation, retains both rows, and preserves replay resistance on a completely reopened host. Scheduler claims are durably at-most-once admissions; the proof does not establish delivery after a crash between occurrence claim and dispatch or cross-process high availability.
