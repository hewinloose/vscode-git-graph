# Git Graph Plus for Visual Studio Code

English | [简体中文](README.zh-CN.md)

Explore Git history in an editor tab or the VS Code panel. Filter the graph by branch, author or path, find a commit beyond the loaded rows, and compare a file before and after a rename.

Git Graph Plus builds on [hansu's fork](https://github.com/hansu/vscode-git-graph) of [Michael Hutchison's Git Graph](https://github.com/mhutchie/vscode-git-graph). See the [license](LICENSE).

## What's new on December 13, 2026

- **Find across filtered history.** Search beyond the first page without manually loading older commits. The graph keeps the selected match, highlighted text and visible rows aligned as you navigate.
- **Path suggestions.** Type part of a tracked file or folder name, select a suggestion, or paste a path from the current repository. You can also enter a pattern directly.
- **File history across renames.** Browse older pages, open a revision, compare two versions using their paths at the time, or jump to a commit and continue loading its history.
- **English and Simplified Chinese.** The graph follows VS Code by default. You can override the graph language independently. Native settings, menus and commands follow VS Code. Switching languages waits for the active graph dialog to close.
- **Large repositories.** Git log records are processed as a stream. The graph renders a window of rows and can append pages when the query and repository state allow it. Superseded searches are cancelled, slow regular expressions time out, and failed refreshes can be retried. The avatar cache and request queue are initialized on demand.

## Install and open

1. Install Git and VS Code. To build from source, use Node.js 18.18 or later with npm. From the repository root run:

   ```sh
   npm install
   npm run package
   ```

2. Run **Extensions: Install from VSIX…** in the Command Palette and select `git-graph-plus-*.vsix`. If you already have a VSIX, skip the build. Reload the window if prompted.
3. Open a Git repository. Click **Git Graph** in the status bar or run **Git Graph: View Git Graph (git log)**. Use **Git Graph: Add Git Repository...** for a nested repository that was not discovered automatically.

## Choose a language

Search Settings for `git-graph.language` or set it in `settings.json`:

| Value | Git Graph view |
| --- | --- |
| `auto` (default) | Follow the VS Code display language. Use English if the language is unsupported. |
| `en` | Always use English. |
| `zh-CN` | Always use Simplified Chinese. |

This setting affects the editor and panel views, not VS Code or other extensions. For matching native menus and graph text, select `auto` and set the VS Code display language. If you change the setting while editing a message or reordering a rebase, finish or cancel the dialog first. The view then applies the latest selection. Commit messages, branch names, paths and Git identifiers such as `stash@{0}` stay unchanged.

## Explore history

### Filter the graph

- **Branches**: show all branches, select one or more, or use patterns from `git-graph.customBranchGlobPatterns`. Hide or show individual branches without deleting them. Set initial branches per repository in **Repository Settings**. Enable `git-graph.repository.singleBranchSelect` to select one branch by default.
- **Authors**: select one or more authors to see their commits. Enable `git-graph.repository.singleAuthorSelect` to select one author by default. In either single-select list, hold `Ctrl` (`Cmd` on macOS) while clicking to select more.
- **Paths**: enter one file, folder or pattern, for example `src/config.ts`, `src/` or `*.ts`. Paths are relative to the repository root. Absolute paths inside the repository are accepted. Do not use `..` segments or comma-separated lists.

Start typing in **Paths** to see up to 50 suggestions derived from tracked files. Use `Up` / `Down` and `Enter` to choose one. Choosing a folder shows its contents. Select **Apply filter** to update the graph or **Clear filter** to remove the restriction. You can also right-click a file or folder in Explorer and choose **Filter in Git Graph**.

### Find a commit or stash

1. With the graph focused, press `Ctrl+F` (`Cmd+F` on macOS). Try a phrase from the commit subject or body, a hash prefix, or `stash@{0}`. Stash messages and hashes are searchable too.
2. Toggle **Match Case** or **Use Regular Expression** as needed. Literal search is case-insensitive by default. A literal hash matches from the start; a regular expression can match anywhere in a hash.
3. Press `Enter` or `Down` for the next match and `Shift+Enter` or `Up` for the previous one. Toggle **Open details for the current match** to inspect each result as you go. Press `Esc` to close Find.

Find follows the active branch, author, path, hidden-branch and first-parent filters. It does not search author names, dates, branch names, tags or filenames as text. For example, to find a change to the parser, set **Paths** to `src/` and search for `parser`. If the history has changed or a refresh fails, press `Enter` to retry. Simplify a regular expression if it times out.

### Follow a file across renames

1. Click a commit, then right-click a tracked file in the changes list and choose **View File History**. History starts at the selected revision, or at `HEAD` for uncommitted changes.
2. Choose **Load more** for earlier revisions. Git Graph follows renames detected by Git and shows the path at each revision. Select **View** to open that version.
3. Check two versions and choose **Compare versions** to open a VS Code diff. Deleted entries have no file to open or select. Click a commit message to jump to the graph. Loading more after the jump continues from that history.

## Work with commits

- **Inspect and compare**: click a commit for its details, then `Ctrl`/`Cmd`-click another to compare. Compare uncommitted changes with a commit, open a diff or the working file, copy a path, or follow a link in the message. Modified-file diff titles show the first-parent and selected commit IDs for Gitective line annotations.
- **Select multiple commits**: use `Ctrl`/`Cmd`-click or `Shift`-click, then right-click to squash or drop selected commits. You can also edit a commit message or reset the last commit.
- **Interactive rebase**: right-click a commit and choose **Rebase...**, or right-click a branch and choose **Rebase current Branch on Branch...**. Select **Interactive Rebase (Todo Editor)** to reorder commits by dragging and assign `pick`, `reword`, `edit`, `squash`, `fixup` or `drop` to each one. **Interactive Rebase (New Terminal)** runs Git in a terminal. Rewriting published commits changes their hashes and can disrupt collaborators.
- **Branches and tags**: create, check out, rename, merge, rebase, reset, delete, fetch, pull or push branches. Create, inspect, delete or push tags. The merge dialog can allow unrelated histories.
- **Commits and local changes**: check out, cherry-pick, drop, merge or revert commits. Clean untracked files, reset changes or create a stash. Apply, pop or drop a stash, or create a branch from it. Copy hashes and reference names from the context menu.
- **Code review**: start a review on one commit or between two commits, excluding uncommitted changes. Unreviewed files appear in bold. Opening a file or its diff marks it reviewed. Reviews survive restarts and expire after 90 days of inactivity.
- **Graph and details**: hover over a vertex to see which branches, tags and stashes include it and whether it is part of `HEAD`. Jump to `HEAD`, resize columns, hide Date, Author or Commit, collapse the summary, or expand and collapse folders in the file tree.

![Git Graph feature demo](https://github.com/hansu/vscode-git-graph/raw/master/resources/demo.gif)

## Keyboard shortcuts

Use `Cmd` instead of `Ctrl` on macOS. These shortcuts apply inside the graph.

| Shortcut | Action |
| --- | --- |
| `Ctrl+F` | Open Find. |
| `Ctrl+H` | Center the commit referenced by `HEAD`. |
| `Ctrl+R` | Refresh the graph. |
| `Ctrl+S` / `Ctrl+Shift+S` | Go to the next / previous loaded stash. |
| `Up` / `Down` | With details open, inspect the previous / next row. In Find, move between matches. |
| `Ctrl+Up` / `Ctrl+Down` | Follow a child / parent on the same branch. Add `Shift` to follow an alternative branch at a fork or merge. |
| `Enter` | Submit the active dialog or advance in Find. |
| `Esc` | Close the active dialog, context menu, Find or commit details. |

## Extension settings

Search VS Code Settings for `@ext:hewinloose.git-graph-plus`. The following `settings.json` example opens the graph in the panel with all three optional toolbar controls visible:

```json
{
  "git-graph.language": "auto",
  "git-graph.viewLocation": "panel",
  "git-graph.toolbarButtonVisibility": { "Remotes": true, "Simplify": true, "Paths": true },
  "git-graph.customBranchGlobPatterns": [{ "name": "Features", "glob": "heads/feature/*" }]
}
```

Use the `git-graph.` prefix for the keys below. See the [upstream settings guide](https://github.com/hansu/vscode-git-graph/wiki/Extension-Settings) for background and screenshots. The installed extension lists the current options and defaults.

| Area | Settings and behavior |
| --- | --- |
| View | `viewLocation`: `editor` (default), `panel` or `both`. `retainContextWhenHidden` trades memory for faster tab switching. `stickyHeader` keeps column headings visible. |
| Layout | `defaultColumnVisibility`, `referenceLabels.alignment`, `referenceLabels.combineLocalAndRemoteBranchLabels`, `tabIconColourTheme`, `showStatusBarItem`, `sourceCodeProviderIntegrationLocation` and `openNewTabEditorGroup` control placement and labels. |
| Commit details | `commitDetailsView.autoCenter`, `commitDetailsView.autoScroll`, `commitDetailsView.location`, `commitDetailsView.fileView.type` and `commitDetailsView.fileView.fileTree.compactFolders` control scrolling, placement and file layout. |
| Appearance | `graph.colours`, `graph.style`, `graph.uncommittedChanges`, `date.format` and `date.type` control the graph and dates. `enhancedAccessibility` adds letter indicators for file changes. |
| Text | `markdown` enables inline formatting. `customEmojiShortcodeMappings` adds emoji mappings. `fileEncoding` controls historical file decoding. See [supported encodings](https://github.com/ashtuchkin/iconv-lite/wiki/Supported-Encodings). |
| Actions | `contextMenuActionsVisibility`, `keyboardShortcut.*` and `dialog.*` configure menus, shortcuts and dialog defaults. `dialog.rebase.launchInteractiveRebase` preselects the **Todo Editor**, not the terminal. |
| Repositories | `maxDepthOfRepoSearch`, `repositoryDropdownOrder` and `openToTheRepoOfTheActiveTextEditorDocument` control discovery, ordering and the initial repository. |
| Loading | `repository.commits.initialLoad`, `repository.commits.loadMore` and `repository.commits.loadMoreAutomatically` control page sizes and automatic loading. `repository.commits.order` selects the [Git log order](https://git-scm.com/docs/git-log#_commit_ordering). |
| Commit display | `repository.commits.mute.*`, `repository.commits.showSignatureStatus` and `repository.useMailmap` control muted commits, signatures and author identities. |
| Avatars | `repository.commits.fetchAvatars` is off by default. Enabling it allows author and committer email addresses to be sent to GitHub, GitLab or Gravatar depending on the remote. |
| History | `repository.onLoad.*`, `repository.onlyFollowFirstParent`, `repository.includeCommitsMentionedByReflogs`, `repository.showCommitsOnlyReferencedByTags` and `repository.simplifyByDecoration` control initial navigation and history selection. |
| Visibility | `repository.showRemoteBranches`, `repository.showRemoteHeads`, `repository.showStashes`, `repository.showTags`, `repository.showUncommittedChanges` and `repository.showUntrackedFiles` control what appears. |
| Fetch and signing | `repository.fetchAndPrune` removes stale remote-tracking refs. `repository.fetchAndPruneTags` also removes local tags missing from the remote. Use care with multiple remotes. `repository.sign.commits` and `repository.sign.tags` enable signing. |
| Tools | `integratedTerminalShell` selects the shell. VS Code's separate `git.path` setting points to the Git executable. |

In **Repository Settings**, manage remotes, fetch and prune, configure issue links, and set up pull request creation for Bitbucket, GitHub or GitLab. Use `git-graph.customPullRequestProviders` for [custom providers](https://github.com/hansu/vscode-git-graph/wiki/Configuring-a-custom-Pull-Request-Provider). Export repository configuration to a file to share it with your team.

## Commands

Search for **Git Graph** in the Command Palette. Some commands are available only in the relevant context menu or editor.

| Command ID | Action |
| --- | --- |
| `git-graph.view` | Open the graph in the configured location. |
| `git-graph.viewInEditor` | Open the graph in an editor. |
| `git-graph.viewInPanel` | Open the graph in the panel. |
| `git-graph.openWithPathFilter` | Filter by the selected Explorer path. |
| `git-graph.openFile` | Open the working file from a Git Graph diff. |
| `git-graph.addGitRepository` | Add a Git repository. |
| `git-graph.removeGitRepository` | Remove a repository from Git Graph. |
| `git-graph.fetch` | Open the graph and fetch from remotes. |
| `git-graph.clearAvatarCache` | Clear the avatar cache. |
| `git-graph.resumeWorkspaceCodeReview` | Resume a workspace code review. |
| `git-graph.endSpecificWorkspaceCodeReview` | End a selected review. |
| `git-graph.endAllWorkspaceCodeReviews` | End all reviews in the workspace. |
| `git-graph.version` | Show version information. |

## Release notes and acknowledgements

See the [change log](CHANGELOG.md) for release notes. Thank you to all Git Graph contributors. Icons include [GitHub Octicons](https://octicons.github.com/) ([license](https://github.com/primer/octicons/blob/master/LICENSE)) and [Icons8](https://icons8.com/icon/pack/free-icons/ios11) ([license](https://icons8.com/license)).
