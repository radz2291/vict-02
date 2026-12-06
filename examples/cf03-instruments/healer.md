# CF03 Stage 05: Healer qualification

From the repository root, after building the workspace packages:

```sh
node examples/cf03-instruments/healer.mjs
```

The Healer is a workflow across public VICT instruments. It is not a standalone
`vict healer` command. This proof uses the public SDK path: runtime graph activation
and execution, native runtime inspection, application and release compilation, and
the ControlPlaneService ChangeSet lifecycle. The generic CLI exposes governed draft
and ChangeSet commands, but a concrete host must provide its supported draft edits and
diagnostic surfaces. The older CF02 Healer binding port is specific to that fixture;
it is not invoked here.

- **Unresolved binding.** A proposed workflow points at a capability not registered
  by its host. Runtime activation reports `UNKNOWN_CAPABILITY`; the proposed workflow
  cannot execute and never changes serving selection. Its repair names the actual
  registered capability, and the selected activation's structured binding evidence
  must contain the exact capability revision before the original journey is rerun.
- **Registered dependency fails.** A selected workflow resolves its capability, but
  the intentionally unavailable offline dependency throws. The native run records
  `VICT_RUNTIME_CAPABILITY_THREW`, without writing a record. The replacement registered
  revision is actually exercised through the same VICT runtime.
- **Authority and preservation.** A separate installer publishes a compiled candidate
  without selecting it. The native validation and exact-candidate simulation are
  attached to the proposal. A simulation invokes the same registered capability but
  uses a separate SQLite database selected by trusted fixture context. A reviewer
  approves and the installer commits. A different release whose simulation is
  blocked cannot commit even with approval; an unrelated actor cannot approve a
  healthy repair, nor can the installer select it by committing before approval.
  These attempts preserve the exact selection receipt and original records.
- **Read-back and recovery.** The native operation receipt, selected release and
  activation agree; the repaired journey writes one record, alongside the retained
  original, and both are verified after reopening SQLite.

These are two isolated headless CF03 synthetic applications, not Quellight; no
browser UI, production repair, publication or deployment is claimed. The test
removes its own temporary data and prints structural IDs, outcomes and counts only.
