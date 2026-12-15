# Governed on-demand agent skills

VICT binds skill eligibility to one admitted actor, workspace, profile activation, thread, and turn. The host supplies only immutable skill text and bundled references for active revisioned extensions. The optional Mastra adapter uses native Workspace skill discovery and the Skill Search Processor. It offers no workspace filesystem, sandbox, scripts, or new governed capability. A skill never changes the activation's effect or approval authority.

| Trigger | Native path | Review proof |
| --- | --- | --- |
| Search and load in an admitted chat turn | Mastra Skill Search Processor over an inline, revisioned Workspace catalog | No guidance before a load. The tool result contains a safe receipt. Only the current admission can see the catalog or receive the selected guidance. |
| Read a bundled reference after loading a skill | Mastra Workspace `getReference` with an exact admitted reference key | Read-only. No arbitrary files, paths, scripts, or tool execution. Reference contents stay in the current model context. |
| Continue after extension or session change | Fresh processor per turn and live authorization before discovery, load, read and each model step | Revoke immediately on a warm thread, including previously loaded instructions. Keep the underlying conversation and existing approvals intact. |

The baseline is VICT `55d64f119dfd694bbd4c5031fc4a97862c7e5c8b`. The consuming Tori review still uses its audited Mastra `1.88.0-alpha.10` archive. A local no-provider probe against those exact bytes verified native inline Workspace search, on-demand load, a bundled reference read, and clearing cached instructions.

On native Windows with locked Mastra `1.64.0`, 40 focused tests passed. The neutral scope test rejects a mismatch in each identity field. The full adapter fixture went through the real Mastra model loop, observed guidance only after a load, and read a bundled reference. The fixture kept its previous reply on eligible unrelated and then disabled turns within the same thread. Neither guidance body appeared in stored messages. The read-only tool receipt and search metadata are deliberately separate from model-authored reply or tool-argument text. [Mastra Skill Search Processor](https://mastra.ai/reference/processors/skill-search-processor)

The compatibility packer applies only the adapter lifecycle and declarations delta to the exact guarded Tori archive. Run strict TypeScript declaration emission for `packages/mastra/src/governed-skills.ts` and pass the emitted directory and preserved guarded archive to `scripts/pack-governed-skills-overlay.py`. The receipt lists every changed distribution member. The native provider dependency versions are selected by the consuming lock.
