<!-- TRELLIS:START -->
# Trellis Instructions

These instructions are for AI assistants working in this project.

This project is managed by Trellis. The working knowledge you need lives under `.trellis/`:

- `.trellis/workflow.md` — development phases, when to create tasks, skill routing
- `.trellis/spec/` — package- and layer-scoped coding guidelines (read before writing code in a given layer)
- `.trellis/workspace/` — per-developer journals and session traces
- `.trellis/tasks/` — active and archived tasks (PRDs, research, jsonl context)

If a Trellis command is available on your platform (e.g. `/trellis:finish-work`, `/trellis:continue`), prefer it over manual steps. Not every platform exposes every command.

If you're using Codex or another agent-capable tool, additional project-scoped helpers may live in:
- `.agents/skills/` — reusable Trellis skills
- `.codex/agents/` — optional custom subagents

Managed by Trellis. Edits outside this block are preserved; edits inside may be overwritten by a future `trellis update`.

<!-- TRELLIS:END -->

# Gateway Check-in repository policy

- Canonical checkout: `E:/MyNewProjects/WebProjects/azurekiln-gateway-checkin`. GitHub is the sole remote.
- Read `C:/Users/lichengyu/.codex/AGENTS.md` when present. These portable rules also apply on other machines.
- Run all builds, tests, analyzers, dependency installation and packaging only on GitHub-hosted Actions. Local work is limited to source editing, Git, text/metadata/hash inspection and Herdr coordination. Do not download build artifacts locally.
- Preserve all existing features. Change only the user's requested scope. Feature implementation follows the migration handoff in `.trellis/tasks/archive/2026-12/12-05-gateway-migration/`.
- Commit each completed change with an English Conventional Commit of at most 72 characters. Do not add AI authorship or attribution trailers. Check status and stage only the assigned files; push after committing.
- Code and workflow changes require a branch and PR. Merge only after every PR CI job succeeds. Documentation and Trellis records may go directly to main. Inspect CI using gh; fix failures before reporting completion.
- Keep only main after integration; delete merged local and remote branches. Archive obsolete branch tips using `archive/<branch>` tags before deleting. Finish with clean checkouts, no open PRs, and successful workflows for the latest main commit.
- Temporary files and worktrees belong under `E:/MyNewProjects/Temp/<repo>-<purpose>-<YYYYMMDD>`. Move finished temporary material into `E:/MyNewProjects/Temp/ARecyclerBin/`; use `git worktree move` for worktrees. Do not delete files or old checkouts automatically.
- Track durable Trellis tasks, specs, research, journals, scripts, `.trellis/.version`, and `.trellis/.developer`. Global agent skills, hooks, and extensions are provided by `azurekiln-agent-dotfiles` rather than duplicated per repo. Ignore runtime state, caches, build outputs, credentials and machine overrides.
- Match qflistudio-next signing policy: public CI carries no production certificate, private key or signing password. Formal native signing belongs to private `qflistudio-release`. This Node.js web application distributes source and Docker configuration and needs no native signing certificate. Preserve upstream HTTPS certificate verification.
- Each active Herdr workspace has one Codex (`gpt-6-astra`, `ultra`), four Pi workers (`newapi/gpt-6.1-sol`, `max`), and one Pi watchdog (`newapi/deepseek-v4.1-flash`). Give workers full repository, scope, acceptance and policy context.
- On Pi stream loss, disconnect, 429 or 100 conversation turns, start `/new`, restore model/thinking and redispatch the complete task. After three concurrency failures switch that worker to DeepSeek Flash; restore Sol for its next task. Watchdogs send `continue` to coordinators only after observed abnormal stops. Use PowerShell for Herdr slash commands, or set `MSYS_NO_PATHCONV=1` in Git Bash.
- Report the result first, followed by file:line, SHA and CI run evidence.
