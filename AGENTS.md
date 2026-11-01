# Cleo repository

- Use the personal repository `vedantdas312-cell/cleo`. Verify the owner and base branch before GitHub operations; use an explicit `--repo vedantdas312-cell/cleo` with GitHub CLI PR commands.
- Do not access or change Oseth-HQ repositories or organization resources.

# Main branch

- Force pushes to `main` are forbidden. Never use `--force`, `--force-with-lease`, or another mechanism to rewrite or replace remote `main` history. Never delete `main`.
- This is an agent workflow restriction. GitHub-side branch protection is not enabled on this private repository under the current account plan.
- Make changes on feature branches and open pull requests. Leave them unmerged unless the user explicitly authorizes merging.
- Fetch the verified repository's latest `main` at the start of repository work and after `main` changes. Preserve unfinished work; fast-forward a clean local `main` and integrate updates into feature branches without destructive resets or cleans.
- Do not create or change README files or product documentation unless the user explicitly requests it.
