# Branch Hiding Design

## Boundaries

- `web/` owns the dropdown eye control, per-commit reference label filtering, and Find behavior.
- `src/` owns per-repository state transport and Git log root selection.
- Preserve the existing separation between selector options and the refs/commits used as history roots. Hidden branches remain available as options.

## State and Data Flow

1. Add a repository-scoped `hideBranches: string[]` field to `GitRepoState`, defaulting to `[]`. Missing values in older persisted state normalize to the empty list.
2. Expose an optional row-action mechanism from `Dropdown` and configure it only for `Branch`. Render an eye/eye-off button after real local and remote-tracking branch options, not `Show All`, `HEAD`, or glob entries. The button has an accessible name/title and stops propagation so it does not select the row. Clicking it updates the current repository state and refreshes commits without closing or changing the current branch selection.
3. Include the hidden branch names and current branch identity in the load-commits request as needed by the backend. Keep direct branch selection as an explicit temporary override: the selected hidden branch is an effective visible root/label for that query, but its persisted hidden entry is unchanged. Other hidden refs remain excluded.
4. In `Show All`, exclude hidden local refs from `--branches` and hidden remote refs from the remote roots when remote branches are enabled. Exclude `HEAD` when it resolves to the hidden checked-out branch. Apply root exclusions before invoking `git log`; never post-filter commits by ancestry.
5. If filtering leaves no positive history roots, return an empty commit result instead of invoking `git log` without revisions (which would default to `HEAD`). Otherwise continue to include enabled tags, reflogs, and stash roots. A commit reachable by any non-hidden branch or other enabled root remains visible, even if it is also reachable from a hidden branch.
6. Apply the same effective hidden-name set when building row labels, graph tooltip labels, and Find's branch-label matches. Explicit selection removes that selected branch from the effective hidden set only for the active query.

## Compatibility and Constraints

- Older repository state has no `hideBranches`; treat that as empty. Do not migrate or reinterpret `hideRemotes`.
- Hidden branch names are Git ref names as supplied by the existing branch list. Match local and remote-tracking names using the same canonical values used by `Branch` options and commit metadata; cover remote prefix normalization in tests.
- Keep existing remote visibility settings, tag/reflog/stash options, author filtering, path filtering, first-parent behavior, and commit ordering intact.
- Verify Git's `--exclude=<pattern>` ordering with `--branches` / `--remotes`; add exclusions before the corresponding ref-expansion options. If exact exclusions cannot be expressed correctly for all supported Git versions, enumerate the applicable refs and filter them before building log roots.

## Main Risks

- `HEAD` can reintroduce a hidden checked-out branch's commits unless its root is excluded based on the current branch identity.
- Local and remote labels can be combined for rendering; filtering must remove only the hidden branch label and preserve visible matching labels on shared commits.
- A dropdown eye click must not trigger selection, close the menu, or lose its filter text/scroll position.
- The Find predicate operates on commit metadata while highlighting rendered row text; both stages must use the same effective label set.

## Rollback

The feature is isolated to repository state, Branch dropdown rendering, commit-load arguments, and reference label presentation. If a regression occurs, default `hideBranches` to empty and revert the load-root and label filters while preserving existing repository fields.
