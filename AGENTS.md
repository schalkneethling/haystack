Read @PR.md when scoping an issue, planning a task, or starting a new implementation.

# Session end

- Before your session ends, check whether the pull request for your branch has merged with `gh pr view <branch> --json state`. A squash-merged branch does not appear in `git branch --merged`. If it has merged, change to the main worktree, run `git worktree remove <path>`, and delete the local branch with `git branch -D <branch>`. `git worktree remove` refuses a worktree with uncommitted changes or untracked files. If it does, do not add `--force`: check whether the changes are needed, save any that are as a patch in the shared Git folder (see below), or leave the worktree in place and record its path in the handoff. Do not run `git worktree prune`, because it also removes entries for worktrees that other sessions and tools created. If it has not merged, leave the worktree in place and record its path in the handoff.
- Never record a path under `/tmp` in a stash message, `STATUS.md`, or a handoff, because `/tmp` can be cleared on restart. Save patches in the shared Git folder instead, which `git rev-parse --git-common-dir` prints. In a linked worktree, `.git` is a file, not a folder.

# Worker types on Dependabot pull requests

A Wrangler update can change the Workers runtime that `apps/worker/worker-configuration.d.ts` was generated from, and then the Quality workflow fails with "Types at worker-configuration.d.ts are out of date". On Dependabot pull requests, the Dependabot Worker types workflow (`.github/workflows/dependabot-worker-types.yml`) regenerates the file and commits it to the pull request's branch. When the types have not changed, it commits nothing. Its commit starts the pull request's next Quality run in an "approval required" state, so someone with write access has to approve that run once.

If the workflow fails, regenerate the types by hand. Check out the pull request's branch, run `vp install` and `vp run @haystack/worker#types`, and check the result with `vp run @haystack/worker#types:check`. Then commit `apps/worker/worker-configuration.d.ts` to that branch with `[dependabot skip]` in the commit message, so that Dependabot can still rebase the pull request. The "Dependency updates" section of `plans/haystack-v1-implementation-plan.md` explains how the workflow works.

<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

<!-- calavera-agent-bootstrap:start -->

# Calavera Agent Guidance

- Use Calavera when the user wants to inspect, compose, preview, apply, or update project tooling.
- Verify the Calavera MCP tools are available before composing a recipe.
- Prefer the Calavera MCP server over hand-authoring `calavera.config.json`.
- If the Calavera MCP tools are not available, stop and help the user register the MCP server from `.agents/calavera/mcp.md`, then reload the agent session if the MCP host requires it.
- Do not inspect npm cache internals or import Calavera source files from a package cache as a substitute for MCP setup.
- Inspect existing project tooling before composing a recipe and raise likely config conflicts early.
- If likely conflicts exist, pause before applying changes. List each conflict as a hard stop or a migration decision the user can approve, and use `dry_run_apply` to show concrete impact when adoption still looks possible.
- Start with `inspect_project`, `list_profiles`, `list_integrations`, and `list_ai_artifacts`; use `describe_integration` when the user asks for more information or an option needs explanation.
- Compose recipes with `compose_recipe`, validate them with `validate_recipe`, and explain the selected integrations with `explain_recipe`.
- Always present `dry_run_apply` output to the user before changing files.
- Call `apply_recipe` only after the user explicitly approves the dry-run result.
- If the MCP transport closes or reports `-32000` during or immediately after `apply_recipe`, treat the outcome as unknown instead of failed. Inspect `calavera.config.json`, `.calavera/state.json`, generated files, and package metadata before retrying the apply.
- Treat files listed by `dry_run_apply` as Calavera-managed outputs. Do not hand-write or edit them; let `apply_recipe` or `create-project-calavera apply` create them after approval.
- Use AskUserTool or the agent client's equivalent when available for profile choices, conflict decisions, and apply approval.

MCP setup notes live in `.agents/calavera/mcp.md`.
<!-- calavera-agent-bootstrap:end -->
