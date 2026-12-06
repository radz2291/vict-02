# Operator qualification (CF03 Stage 05)

The Operator is not a generic editor, and a checked draft is not an approved release. The existing CF02 synthetic Application Proof exposes authenticated, opted-in HTTP draft commands backed by the public `@victframework/control/draft-authoring` protocol. CF03 extends its existing test to verify the candidate's actual runtime behavior and preservation of independently persisted data.

| Step | Public surface | What is enforced |
| --- | --- | --- |
| Edit | `vict draft propose <structuralKey> <zero-based-index>` or `vict draft bind <structuralKey> <allowlisted-revision>` on an opted-in host | Exact installed target/occurrence, separate proposal handle, actor and revision. This lane qualifies reorder, not arbitrary YAML changes. |
| Validate and stage | `vict draft check <handle>`; `vict draft apply <handle>` | Checked exact edit in the draft journal; does not select anything. Replays preserve receipt; wrong actor, missing check and stale revision are rejected. |
| Test and submit | Trusted installer stages the exact compiled candidate using `release publish`; use `changeset propose`, `changeset check` validation/simulation and `changeset evidence` | The candidate uses real proof SSR at the exact plan version, and the controlled preview executes the declared Summarize workflow on the same activation. The preview's SQLite writes are isolated from serving data. |
| Approve and apply | `changeset decide`, then `changeset commit` through separate scoped actors | Author cannot approve; unpublished/different candidate, declined/no approval and stale base fail closed. Installer adopts the selected release only after checking the exact committed operation/evidence receipt and guarded selection revision. |
| Read back | `vict release selected --applicationId app.proof --json`; installed native description briefing/trace; ordinary SSR | Candidate/release versions and structural order match. Rollback restores A with a new occurrence; an earlier draft/change cannot exploit A→B→A. One real serving note survives denied attempts and adapter reopen. |

All commands use the real CLI parser or the public `VictHttpClient` + command catalog over the fixture's authenticated loopback server. The fixture opt-in, mount adoption and test simulator remain deliberately local, not production tools or policy changes.

From a lockfile-installed repo after the hosted-first full build:

```sh
cd examples/application-proof
CF03_OPERATOR_EVIDENCE_FILE=/tmp/cf03-operator.json \
  node ../../node_modules/vitest/vitest.mjs run --config vitest.cf02-verified.config.mts \
  test/operator.test.ts test/operator-serving.test.ts
```

The evidence file records exact tested run, activation, operation digest, installed version, and adverse cases without file paths to SQLite, record content or private draft values. The independent CF02 normal Summarize browser proof may also be rerun using `CF02_BROWSER_EXECUTABLE`; that lane verifies a binding revision changing the output, while this Operator lane verifies a checked structural draft and governed installation end-to-end.
