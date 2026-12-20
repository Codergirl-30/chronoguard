# ChronoGuard — three-minute demo

**Pitch:** ChronoGuard turns a time-dependent regression into a reproducible case, an evidence-based agent handoff, and an independently checked correction. The example is synthetic UTC billing; no customer data or production tools are involved.

Before recording, use a clean candidate checkout, Node 24, native Git, and dependencies installed with `npm ci --ignore-scripts`. From that checkout use the [calendar rehearsal commands](../README.md#calendar-mission-investigate-hand-off-verify). Use a revision with no existing fixture checkpoint for the handoff shot. If the checkpoint is already complete, show its saved receipts instead of deleting or pretending to replay it. No credentials are required. Do not show machine paths, tokens, private repository history, or hosted controls.

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:35 | Calendar dashboard: baseline mismatch and control. | “Adding a billing month to January 31 can skip February. The renewal date is compared to a separate calendar oracle. A mid-month input passes, so the problem is not all renewals.” |
| 0:35–1:15 | Investigator receipt at handoff, then finish the fixture and refresh. | “Omega ran an investigator role that selected a non-leap-century probe. The investigator committed before process exit; the next launcher process continued at review. This recording uses scripted fixture decisions inside Omega, not hosted model inference.” |
| 1:15–2:00 | Reviewer receipt and follow-up rows. | “The reviewer received those observations and proposed a target-month clamp. It can select a reviewed rule; it cannot execute generated code. These are two distinct turn receipts.” |
| 2:00–2:40 | Independent oracle verdict and counts. | “The verifier checks the proposed rule against the oracle on the original cases, passing controls, and held-out dates. Report the counts shown on screen. The rule is verified in this suite, not deployed.” |
| 2:40–3:00 | Sonar gate and evidence JSON. | “The evidence is inspectable locally. Sonar measures repository quality, not whether this candidate rule is correct. If the gate is unavailable for this revision, we show it as unavailable. The longer offline Night Watch is scheduler evidence, not six hours of model activity.” |

## Submission checks

- Rehearse from a clean checkout. Confirm the investigator receipt is unchanged between handoff and completed review, and capture the actual oracle verdict. Do not present the fixture as hosted collaboration.
- Run `npm run test:coverage` and confirm the LCOV file contains TypeScript source paths. A local coverage pass is not a SonarQube quality gate. Only cite a gate tied to the exact analyzed revision; label manually imported evidence as such.
- If a later explicitly authorized hosted run succeeds, record only the completed, reviewable receipts and their verification result. The prior charged reservation is not proof of dispatch or billing and must not be replayed.
- Review the recording and exported material before any approved publication. Keep the video to three minutes and omit credentials, private history, and local runtime files.
