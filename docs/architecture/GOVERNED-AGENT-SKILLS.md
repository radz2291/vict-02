# Governed on-demand agent skills

VICT binds skill eligibility to one admitted actor, workspace, profile activation, thread, and turn. The host supplies only immutable skill text and bundled references for active revisioned extensions. The optional Mastra adapter uses native Workspace skill discovery and the Skill Search Processor. It offers no workspace filesystem, sandbox, scripts, or new governed capability. A skill never changes the activation's effect or approval authority.

| Trigger | Native path | Review proof |
| --- | --- | --- |
| Search and load in an admitted chat turn | Mastra Skill Search Processor over an inline, revisioned Workspace catalog | No guidance before a load. The tool result contains a safe receipt. Only a current admission can request fresh results or receive the selected guidance. |
| Read a bundled reference after loading a skill | Mastra Workspace `getReference` with an exact admitted reference key | Read-only. No arbitrary files, paths, scripts, or tool execution. Reference contents stay in the current model context. |
| Continue after extension or session change | Fresh processor per turn and live authorization before discovery, load, read and each model step | Revoke immediately on a warm thread, including previously loaded instructions. Keep the underlying conversation and existing approvals intact. |

## Hybrid discovery

Configure MastraProductAgent with governedSkills only on trusted hosts. Derive workspaceId from the host. In admit(scope), check the authenticated actor, workspace, thread, turn, profile version and activation. Return undefined for denial. Otherwise supply the exact scope, the complete enabled and assigned revision snapshot and a stillCurrent callback checking session, bindings, assignments and revisions. Return an empty skills array for an authorized empty catalog. Revoke the snapshot on any change and admit afresh next turn.

Use list_skills({}) for “What skills do you have?”. The response is `{ total: number, skills: string[] }`. It contains every admitted name in admission order without descriptions, pagination or truncation. An authorized empty inventory returns `{ total: 0, skills: [] }`. Search results still include descriptions. Treat tool results as conversation metadata that can persist in history. Revocation prevents further access, but cannot retract earlier results. Keep secrets out of metadata. Search remains keyword-based. No catalog is preloaded into prompts. All four tool names are reserved on opted-in adapters after name normalization. Calls consume the turn tool budget. Provider context limits still apply.

## Adoption

Based on stable main 69fe05b84f03ceeb038df54e47dc30ebb43ecee2 and the governed adapter from 1dc0153b383a3c59b0816cebfbd88c9abe04a660. Build with npm ci --ignore-scripts and npm run build:hosted. The stable workspace uses @victframework/mastra 0.4.0-rc.1 and @mastra/core 1.64.0. This source change publishes no package.

For a downstream alpha, reconcile these adapter changes with the maintained profile sources, regenerate a coordinated projection from the reviewed merge SHA, and record its source, lock, package versions and archive integrity. The frozen projection does not automatically inherit this change. Verify the installed set with the host admission policy and enable the four names in any tool filter. Check inventory, denial, loading and revocation through a real chat turn before activation. Do not patch dist or substitute the stable adapter alone into an alpha set.
