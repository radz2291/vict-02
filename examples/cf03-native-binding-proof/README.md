# Relay Desk: CF03 Stage 02 native binding proof

Two real actions in one small, local-only app. The stock VICT Conversation sends a typed message through the pinned native workflow; the stock VICT Form saves a desk record through the governed mutation binding. Both actions use the same release and generation. The fixture does not dispatch through its own action map.

## Try the actual UI

From the repository root with locked dependencies and the framework built as described in the Stage 02 handoff:

```sh
node_modules/.bin/vite --config examples/cf03-native-binding-proof/vite.config.ts
```

Open [Relay Desk](http://127.0.0.1:5272/desk/dispatch). Choose **Use editor session**. Enter text in **Message** and press **Send**. Edit **Desk status** and press **Save**. Reload and see the message and status from actual SQLite storage. Choose **Use viewer session** to see both writes refused, including a visible failure rather than a false success. Open [structure](http://127.0.0.1:5272/api/structure) separately: the selected release description identifies Send’s actual workflow binding and Save’s actual resource edge. Structure is not execution evidence. With an editor session, the receipt path `/api/receipts/<runId>` allows reading the matching real run identity and status, not its payload. Viewers cannot read it.

Session buttons intentionally choose synthetic local users and create opaque server-issued cookies that resolve to fixture grants. Caller-supplied identity or permission assertions cannot grant access. This role selector is a disposable proof harness, **not** production authentication. Vite binds to the explicit IPv4 loopback only; never expose this fixture to a network. Paths and records are synthetic. A fresh, separate temp directory is created by default. To inspect persistent synthetic data across a manually restarted process, set `CF03_RELAY_DATA_DIR` to a dedicated empty test directory before launching.

## Repeat the non-browser proof

On a **fresh** running fixture, from the repository root:

```sh
node examples/cf03-native-binding-proof/verify-http.mjs
```

This proves the ordinary transport path, both matching release/generation receipts, both storage effects, installed structure, role denial, spoof/stale/contract rejection with zero writes, and separate run-read permission. In a managed shell whose process network is isolated by command, start Vite and execute this verifier within a single command.

Run recovery independently with temporary files:

```sh
node examples/cf03-native-binding-proof/verify-recovery.mjs
```

The first **admitted native dispatch** commits one keyed SQLite CREATE, then the synthetic specialist throws before its acknowledgement. The host reports an uncertain effect and a non-completed run; the separate authorized receipt reads `running`. The fixture closes and reopens both actual database handles, restores the exact activation, fires the native retry timer once, and resumes the **same run**. A second recovery fires zero timers; independent data read shows the identical one stored row. This is keyed workflow CREATE recovery, not an idempotency claim for the distinct direct UPDATE. The proof reopens the data and runtime stores in the same test process; it does not simulate a hard process crash.

## Repeat the browser interaction

On an isolated Linux runner with headless Chromium installed, stop any other processes using the fixture's ports first, then run:

```sh
CF03_CHROMIUM=/path/to/chromium bash examples/cf03-native-binding-proof/verify-browser.sh
```

The script uses a fresh local browser profile and synthetic SQLite directories on loopback. It uses the stock controls to send, save, reload, choose the viewer session, and verify a refused write and run read. It observes the real browser responses without replacing them. No browser dependency is added to VICT's package set.
