# Branch Hiding Implementation Plan

## Steps

1. Before implementation, load `trellis-before-dev` guidance for both the `src/` backend and `web/` frontend layers. Start this Trellis task only after the user approves the final planning summary.
2. Add `hideBranches` to `GitRepoState`, defaults, persisted-state normalization, and relevant message/request types. Verify older state payloads still load as an empty hidden set.
3. Extend the shared `Dropdown` with an optional per-option action that is enabled only for the Branch dropdown. Render accessible eye/eye-off controls for local and remote-tracking refs; stop click propagation and retain dropdown selection, open state, filtering, and scroll position. Wire toggle to repository persistence and commit reload.
4. Pass hidden refs and current branch identity through the commit-load path. Update Git log root construction for `Show All`: exclude hidden local/remote refs and suppress `HEAD` only when it aliases a hidden checked-out branch. If no positive roots remain, return an empty result rather than invoke Git with no revisions. Preserve enabled tags, reflog, stash, visible branch, and path-filter behavior. Implement the direct-selection temporary override without changing persisted state.
5. Centralize effective hidden-label filtering and apply it consistently to commit rows, graph tooltips, and both Find matching and highlighting. Ensure explicitly selected hidden branches are visible for that query.
6. Add focused tests for Git log arguments, state defaults/compatibility, Branch dropdown action isolation, label/tooltips, and Find. Include local and remote refs, checked-out hidden branch/`HEAD`, no remaining roots, explicit selection, shared ancestry, and commits retained by tags/stashes/reflogs or other visible refs.
7. Run focused tests, then the full test suite, lint, source/web compilation, and inspect the final diff for unrelated changes.

## Validation Commands

- `npm test -- --runInBand tests/dataSource.test.ts`
- `npm test -- --runInBand`
- `npm run lint`
- `npm run compile-src`
- `npm run compile-web`

The repository scripts are defined in `package.json:1642-1654`. Run commands from the repository root. If dependencies are not installed, report the missing prerequisite rather than changing dependency manifests as part of this task.

## Review Gates

- Verify eye controls appear only on local and remote branch rows, and clicking one never changes selected branches.
- Verify hidden refs remain selectable and direct selection temporarily reveals their labels/history without clearing persisted state.
- Verify `Show All` root construction omits hidden branch refs and the hidden checked-out branch's `HEAD`, but preserves commits reachable through any other eligible root.
- Verify label filtering is consistent across rows, tooltips, Find matching, and Find highlighting.
- Verify persisted state remains repository-scoped and defaults cleanly for existing repositories.

## Rollback Points

- Revert the optional dropdown row-action hook independently if it affects other dropdowns.
- Revert hidden-root argument construction independently if Git version compatibility or root behavior is incorrect.
- Revert reference label filtering independently; persisted hidden state can remain stored and become effective again in a later fix.
