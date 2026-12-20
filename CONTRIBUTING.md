# Contributing

Create `feature/<description>` branches from the latest `master`; open PRs to `master`, the existing default branch. Keep feature branches current by rebasing, and do not push directly to `master`. Do not introduce LEAF's develop/main branches into this repository.

Commit after each requested implementation step with Conventional Commits: `<type>(optional scope): <present-tense description>`, lowercase type and no trailing period. Review the complete diff, run relevant checks, and report limits in the PR. Never commit credentials, environment files, dependency directories or private datasets. Merge through review; do not merge the PR automatically.

## Quality checks

Run `pnpm install` to enable the pre-commit hook. It uses lint-staged to hide unstaged edits in partially staged files, fix imports and formatting, and check staged source. Review staged changes after automatic fixes. Install uv for Python checks.

- `pnpm quality` checks formatting, TypeScript imports and hooks, and inference Python with Ruff and Pyright. Pyright runs in an isolated Python 3.11 environment without model packages. It checks project code and available stubs, skipping unresolved SDK imports.
- `pnpm lint` also applies workspace lint rules to existing source. Import ordering, service conventions and hook dependencies are warnings there and errors in the quality check.
- `pnpm format:check` checks Prettier alone. Use four spaces, single quotes and a 180-column target. Group imports by side effects, Node built-ins, external packages, workspace aliases and relative modules.

[The baseline](scripts/quality-baseline.json) records existing violations by tool, path and SHA-256 digest. Editing a file invalidates its exemption. Fix the file and remove its stale entries when convenient. Never refresh hashes to bypass a failure. The pre-commit hook ignores exemptions. Avoid repository-wide formatting during unrelated work.

## Platform UI work

Create each `feature/ui-<change>` branch directly from the latest `master` and open its PR directly to `master`. Do not create child branches from an ongoing UI branch or use `feature/platform-ui` as an integration target. Reuse the existing shared design-system components; extend or compose them before introducing a new primitive. See [the UI workflow](docs/ui-workflow.md).
