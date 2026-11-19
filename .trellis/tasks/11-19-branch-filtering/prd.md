# Branch 分支屏蔽

## Goal

让用户能从 `Branch` 下拉菜单隐藏本地或远程分支引用，以及仅由被隐藏分支可达的提交，同时保留分支的可选性和可恢复性。

## Background and Repository Evidence

- `web/main.ts:99-105` wires Branch selection to commit reloads; `web/main.ts:669-681` constructs options from `HEAD`, configured globs, and local/remote `gitBranches`.
- `web/dropdown.ts:249-285` renders each option as a selectable row and currently has no row action.
- `src/types.ts:206-229` and `src/extensionState.ts:20-43` define repository-scoped persisted state. Existing remote hiding is not reusable as-is because it removes remote branch options (`src/dataSource.ts:1725-1749`).
- `src/dataSource.ts:1909-1933` uses explicit branch selections as Git log roots. `Show All` expands branch, tag, remote, reflog, and stash roots, and always adds `HEAD`.
- Commit rows and graph tooltips derive reference labels separately (`web/main.ts:1234-1276`, `web/graph.ts:881-923`); Find matches local and remote labels from commit data (`web/findWidget.ts:229-245`). Graph lines represent commit-parent topology, not one track per branch.

## Requirements

- Persist the hidden branch set per repository; support local and remote-tracking branches.
- Keep hidden branches in the `Branch` dropdown. Place a small eye toggle after each branch name; toggling visibility must not select or deselect the branch. The same control restores a hidden branch; do not add a separate management entry.
- Hide references for hidden branches from graph commit rows, graph tooltips, and Find matching while hidden. Explicitly selecting a hidden branch temporarily reveals its history and labels, including Find matching, for that active query only; the persisted hidden state remains unchanged.
- In `Show All`, omit hidden branch refs as positive Git log roots. If `HEAD` points to a hidden checked-out branch, omit that `HEAD` root too. Do not remove commits after Git log has loaded them.
- Preserve any commit reachable through another eligible root, including non-hidden branch refs, tags, remotes, reflogs, and stashes. Shared commits remain visible with their non-hidden labels.
- Persist visibility changes and restore them when the repository view is reopened.

## Acceptance Criteria

- Eye controls appear after local and remote-tracking branch options; activating a control changes visibility without changing Branch selection.
- A hidden branch remains selectable. Explicit selection shows its reference and history for that query; leaving that selection returns to the saved hidden behavior.
- Hidden branches and their labels are absent from `Show All` graph rows, tooltips, and Find branch-label matches, except while explicitly selected.
- Commits reachable only from hidden branch refs are absent from `Show All`; commits reachable via any other eligible root remain visible, including commits on the hidden current branch when a tag, stash, reflog, or another visible ref keeps them reachable.
- Hiding a currently checked-out branch excludes its `HEAD` root from `Show All`.
- If no eligible positive history roots remain, `Show All` returns no commits rather than falling back to Git's implicit `HEAD` default.
- Hide state is repository-scoped, survives view reopening, and can be reversed through the same eye control.

## Out of Scope

- Hiding `HEAD`, glob filters, tags, stashes, or reflogs as independent selectable items.
- Pruning shared ancestry or changing commit-parent graph topology after loading.
- A separate hidden-branch management page or dialog.

## Open Questions

None. Technical implementation details and test coverage are specified in `design.md` and `implement.md`.

