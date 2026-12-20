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
- For the submission revision, run `npm run test:coverage` and confirm the LCOV file contains TypeScript source paths. For a separately approved hosted analysis, match the GitHub push SHA, LCOV artifact SHA, and Sonar analysis SHA. Import the exact analysis via the [quality evidence procedure](../README.md#sonarqube-cloud-repository-quality-evidence-phase-8b) and confirm the same gate appears in the dashboard. `ERROR`, `WARN`, `NONE`, stale evidence and missing evidence are not passing results. A local LCOV pass is not a hosted gate; label a manually imported gate accordingly.
- For a successful Ollama or separately approved hosted mission, show two distinct committed Omega receipts and the actual verification verdict. Label the provider route on screen; if only the scripted fixture worked, keep the fixture label. Provider rejections and held reservations are not a verified correction or proof of billing. Do not replay a held turn.
- Check the [organizer's qualifying requirements](https://www.wemakedevs.org/hackathons/nightshift) before submission. The short calendar demo and staged recovery are not the six-hour unattended run log. Use the separate qualifying log only if a real run meets the requirement; never pad the log or infer agent activity from elapsed time.
- Review the recording and exported material before any approved publication. Keep the video to three minutes and omit credentials, private history, and local runtime files.
