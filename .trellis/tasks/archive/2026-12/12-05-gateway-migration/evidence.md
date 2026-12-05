# Migration evidence

Date: 2026-12-05.

## Preservation

The old checkout initially had no Git remote and two local commits, ending at `a08140f1483da2b3769eb9027970928707a60054`. Seven groups of Trellis/platform setup files were untracked. `.trellis/.developer` was ignored.

Commit `016356d6f9c92f0a668dc305b71302ad1ca1d0e3` preserved Trellis 0.6.17, developer identity, all three platform integrations, skills, tasks and journals. Independent read-only review counted 189 tracked files, zero runtime/build/secret-path matches and zero common token/private-key signatures. Existing application code, tests and startup script remained identical to the original commit. Existing incomplete bootstrap records remain marked incomplete.

Commit `cac18b8de2d92705d62e1b9860ca46cbd8799206` added cloud CI and delivery policy. The README validation instructions now direct validation to GitHub Actions. No local tests, builds, analyzers, installs or packaging were executed.

## GitHub and CI

Repository `azurekiln2333/azurekiln-gateway-checkin` is PUBLIC. Both fetch and push use its HTTPS GitHub origin. PR #1 merged only after successful checks.

| Revision | Run | Trigger | Conclusion |
| --- | --- | --- | --- |
| cac18b8 | 47505933292 | Branch push | success |
| cac18b8 | 47505935066 | Pull request | success |
| 649a0fe | 47506059524 | Main push | success |
| ba16e14 | 47506472044 | Main push | success |

Cloud guard, Ubuntu verification, Windows verification and source package jobs succeeded. Version-tag release publication is conditional and was skipped for these non-tag events. Formal certificate signing is not applicable to this source-only web application; the recorded policy delegates future native signing to private qflistudio-release.

## First equality checkpoint

Old checkout: `D:/MyOtherNewProj/chatflows-checkin`. New checkout: `E:/MyNewProjects/WebProjects/azurekiln-gateway-checkin`, cloned from GitHub after merge and pulled with fast-forward only.

Both checkouts and GitHub main were `649a0feeadf7552e3896a473dfa4c8e235fb620b`. Both Git trees were `bc383b402182b66c075a2199eaa1145ae093ee6b`. Both working trees were clean. The only branch was main; PR list was empty. Each checkout had exactly its own primary worktree; no auxiliary worktree existed.

After this record and handoff closeout are committed, the coordinator must pull both checkouts, repeat equality/cleanliness checks, and wait for the final main workflow before releasing the successor to write.

## Herdr handoff

Old workspace w96: one Codex, four Sol/max Pi workers and DeepSeek watchdog w96:p6. New existing workspace w98: Codex w98:p1 visibly reports gpt-6-astra ultra; four Pi workers configured Sol/max; DeepSeek watchdog w98:p6 added. The four initial Sol workers encountered upstream service failures; recovery was assigned to the watchdog. An independent source/CI review completed successfully while recovery continued.

The complete authorized feature list and protocol findings are in handoff.md. Old-directory source is preserved in GitHub and the new clone. Close old Herdr sessions before removing the old directory; the coordinator does not delete source directories.

## Handoff acknowledgement and final preservation audit

New coordinator w98:p1 acknowledged the complete instructions through Herdr and confirmed clean main at `ba16e149ab5a42139e3027a1bd4527c1d5ced77c`, tree `df7c9e3c7d3f2ebde10f90908427276938689c82`. GitHub's commit API and the old checkout matched both values. The new DeepSeek watchdog w98:p6 acknowledged monitoring all five new agents and the error/100-turn recovery rules. The four worker terminal footers show `newapi / gpt-6.1-sol / max`; the Codex footer shows `gpt-6-astra ultra`.

All 194 tracked files were present in both clones. Text comparison found zero content differences after line-ending normalization; six files differed only in LF/CRLF checkout representation. Re-materializing those clean old-checkout files from the Git index aligned their checkout representation without changing tracked content. There are no untracked source files, auxiliary worktrees or unfinished migration branches. Old/new primary checkouts are independent clones, so removal of the old clone does not affect the new Git repository.

Migration is complete. The new coordinator is authorized to begin the separately scoped feature implementation after the final GO message. Final closeout commit/run IDs and the last byte-hash comparison are supplied in the coordinator's handoff message; no application feature is claimed complete by this migration task.
