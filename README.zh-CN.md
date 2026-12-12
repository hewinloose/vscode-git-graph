# Git Graph Plus：Visual Studio Code 的 Git 历史视图

[English](README.md) | 简体中文

在 VS Code 的编辑器选项卡或面板中浏览 Git 历史。你可以按分支、作者或路径筛选提交图，直接搜索尚未加载的提交，也可以比较文件重命名前后的版本。

Git Graph Plus 基于 [hansu 的分支](https://github.com/hansu/vscode-git-graph) 开发，原项目为 [Michael Hutchison 的 Git Graph](https://github.com/mhutchie/vscode-git-graph)。详见[许可证](LICENSE)。

## 2026 年 12 月 13 日更新

- **在筛选结果中跨页查找**：无需手动加载更早的提交。切换匹配项时，提交图会滚动到对应行，并高亮匹配的文本。
- **路径建议**：输入已跟踪文件或文件夹的部分名称即可选择建议，也可以粘贴当前仓库内的路径，或直接输入匹配模式。
- **跨重命名查看文件历史**：向前翻页查看旧版本，按各版本当时的路径比较文件，或跳转到对应提交后继续加载历史。
- **英文和简体中文**：提交图默认跟随 VS Code 的显示语言，也可以单独设置。原生设置、菜单和命令始终跟随 VS Code。若切换语言时提交图中有对话框打开，视图会等对话框关闭后再更新。
- **大仓库性能优化**：流式处理 Git 日志，按可见范围渲染提交行。查询条件和仓库状态允许时，直接追加下一页。新搜索会取消旧搜索，耗时过长的正则表达式会超时，刷新失败后可以重试。头像缓存和请求队列改为按需初始化。

## 安装与打开

1. 安装 Git 和 VS Code。如果已有 VSIX 安装包，可直接跳到第 2 步。从源码构建需要 Node.js 18.18 或更高版本及 npm。在仓库根目录运行：

   ```sh
   npm install
   npm run package
   ```

2. 在命令面板中运行 **扩展: 从 VSIX 安装…**，选择 `git-graph-plus-*.vsix`。如有提示，请重新加载窗口。
3. 打开一个 Git 仓库。单击状态栏中的 **Git Graph**，或运行 **Git Graph: 查看 Git Graph (git log)**。如果没有自动发现嵌套仓库，可运行 **Git Graph: 添加 Git 仓库...**。

## 选择语言

在 VS Code 设置中搜索 `git-graph.language`，或在 `settings.json` 中设置：

| 值 | Git Graph 视图语言 |
| --- | --- |
| `auto`（默认） | 跟随 VS Code 的显示语言。不支持当前语言时使用英文。 |
| `en` | 始终使用英文。 |
| `zh-CN` | 始终使用简体中文。 |

此设置只影响编辑器和面板中的 Git Graph 视图，不会更改 VS Code 或其他扩展的语言。要让原生菜单与提交图的语言一致，请选择 `auto`，然后设置 VS Code 的显示语言。如果在编辑提交消息或调整变基顺序时切换语言，可以继续操作。完成或取消对话框后，视图会应用最后一次选择的语言。提交消息、分支名称、文件路径以及 `stash@{0}` 等 Git 标识保持原样。

## 浏览历史

### 筛选提交图

- **分支**：显示全部分支、选择一个或多个分支，或使用 `git-graph.customBranchGlobPatterns` 中的匹配模式。隐藏分支不会删除它。可在**仓库设置**中为每个仓库指定初始显示的分支。启用 `git-graph.repository.singleBranchSelect` 后，默认单选分支。
- **作者**：选择一位或多位作者，查看他们的提交。启用 `git-graph.repository.singleAuthorSelect` 后，默认单选作者。分支和作者列表处于单选模式时，按住 `Ctrl`（macOS 上为 `Cmd`）单击可多选。
- **路径**：每次输入一个文件、文件夹或匹配模式，例如 `src/config.ts`、`src/` 或 `*.ts`。可使用相对于仓库根目录的路径，也可使用仓库内的绝对路径。路径中不能包含 `..` 路径段，也不能用逗号分隔多个路径。

在**路径**中输入内容后，最多会显示 50 条来自已跟踪文件的建议。按 `↑` / `↓` 选择，按 `Enter` 确认。选择文件夹后可继续浏览其内容。单击**应用筛选**更新提交图，单击**清除筛选**移除路径限制。也可以在资源管理器中右键单击文件或文件夹，选择**在 Git Graph 中筛选**。

### 查找提交或储藏

1. 让提交图获得焦点，按 `Ctrl+F`（macOS 上为 `Cmd+F`）。可以输入提交标题或正文中的一段文字、哈希前缀或 `stash@{0}`，也可以搜索储藏消息和储藏的哈希。
2. 按需启用**区分大小写**或**使用正则表达式**。普通文本搜索默认不区分大小写。搜索哈希时，普通文本从开头匹配，正则表达式可匹配任意位置。
3. 按 `Enter` 或 `↓` 跳到下一项，按 `Shift+Enter` 或 `↑` 返回上一项。启用**打开当前匹配项的详情**可逐项查看详情。按 `Esc` 关闭查找。

查找会遵循当前的分支、作者、路径、隐藏分支和仅跟随第一父提交等筛选条件。它不会把作者姓名、日期、分支名称、标记或文件名当作搜索文本。例如，要查找 `src/` 下与解析器有关的提交，先将**路径**设为 `src/`，再搜索 `parser`。如果历史已更改或刷新失败，按 `Enter` 重试。正则表达式超时时，可简化表达式后再试。

### 跟踪重命名前后的文件历史

1. 单击一个提交，在更改列表中右键单击已跟踪的文件，选择**查看文件历史**。历史从所选版本开始；对于未提交的更改，则从 `HEAD` 开始。
2. 单击**加载更多**查看更早的版本。Git Graph 会跟随 Git 检测到的重命名，并显示每个版本当时的路径。单击**查看**打开对应版本。
3. 勾选两个版本，单击**比较版本**，在 VS Code 中查看差异。删除文件的记录没有可打开或勾选的文件版本。单击提交消息可跳到提交图中的对应提交，跳转后仍可沿该历史继续加载。

## 常用 Git 操作

- **查看和比较**：单击提交查看详情，按住 `Ctrl` / `Cmd` 单击另一条提交进行比较。还可以将未提交的更改与某次提交比较、查看差异、打开工作区文件、复制路径或打开提交消息中的链接。已修改文件的差异视图标题会显示第一父提交和所选提交的 ID，供 Gitective 显示行注释。
- **多选提交**：按住 `Ctrl` / `Cmd` 或 `Shift` 单击以选择多个提交，再右键单击以压缩或丢弃所选提交。还可以编辑提交消息或撤销上次提交。
- **交互式变基**：右键单击提交，选择**变基...**，或在目标分支的右键菜单中选择将当前分支变基到该分支。选择**交互式变基（任务编辑器）**后，可以拖动提交调整顺序，并为每个提交指定 `pick`、`reword`、`edit`、`squash`、`fixup` 或 `drop`。选择**交互式变基（新终端）**则在终端中运行 Git。改写已推送的提交会改变其哈希，可能影响其他协作者。
- **分支和标记**：创建、签出、重命名、合并、变基、重置、删除、抓取、拉取或推送分支。创建、查看、删除或推送标记。在合并对话框中可允许合并不相关的历史。
- **提交和本地更改**：签出、挑拣、丢弃、合并或还原提交。清理未跟踪的文件、重置更改或创建储藏。可以应用、弹出或删除储藏，也可以从储藏创建分支。使用右键菜单可复制哈希和引用名称。
- **代码审查**：审查单个提交或两个提交之间的差异，不包含未提交的更改。未审查的文件以粗体显示，打开文件或其差异视图后即标记为已审查。重启后可以继续审查，连续 90 天无操作的审查会过期。
- **提交图和详情**：将鼠标悬停在节点上，查看哪些分支、标记和储藏包含该提交，以及它是否在 `HEAD` 的历史中。可跳转到 `HEAD`、调整列宽、隐藏日期、作者或提交列、折叠摘要，或展开和折叠文件树中的文件夹。

![Git Graph 功能演示](https://github.com/hansu/vscode-git-graph/raw/master/resources/demo.gif)

## 快捷键

以下快捷键在提交图内生效。macOS 上请用 `Cmd` 代替 `Ctrl`。

| 快捷键 | 操作 |
| --- | --- |
| `Ctrl+F` | 打开查找。 |
| `Ctrl+H` | 将 `HEAD` 指向的提交滚动到视图中央。 |
| `Ctrl+R` | 刷新提交图。 |
| `Ctrl+S` / `Ctrl+Shift+S` | 跳到下一条 / 上一条已加载的储藏。 |
| `↑` / `↓` | 打开提交详情时查看上一行 / 下一行；在查找框中切换匹配项。 |
| `Ctrl+↑` / `Ctrl+↓` | 沿同一分支跳到子提交 / 父提交。同时按住 `Shift` 可在分叉或合并处沿另一条分支移动。 |
| `Enter` | 提交当前对话框，或在查找框中跳到下一项。 |
| `Esc` | 关闭当前对话框、右键菜单、查找框或提交详情。 |

## 扩展设置

在 VS Code 设置中搜索 `@ext:hewinloose.git-graph-plus`。以下 `settings.json` 示例会在面板中打开提交图，并显示工具栏上的全部三个可选控件：

```json
{
  "git-graph.language": "auto",
  "git-graph.viewLocation": "panel",
  "git-graph.toolbarButtonVisibility": { "Remotes": true, "Simplify": true, "Paths": true },
  "git-graph.customBranchGlobPatterns": [{ "name": "Features", "glob": "heads/feature/*" }]
}
```

下表中的扩展设置键需加上 `git-graph.` 前缀。背景说明和截图见[上游项目设置指南](https://github.com/hansu/vscode-git-graph/wiki/Extension-Settings)。当前可选值和默认值以已安装扩展的设置页为准。

| 类别 | 设置与用途 |
| --- | --- |
| 视图 | `viewLocation` 可选 `editor`（默认）、`panel` 或 `both`。`retainContextWhenHidden` 通过保留上下文加快选项卡切换，但会占用更多内存。`stickyHeader` 固定列标题。 |
| 布局 | `defaultColumnVisibility`、`referenceLabels.alignment`、`referenceLabels.combineLocalAndRemoteBranchLabels`、`tabIconColourTheme`、`showStatusBarItem`、`sourceCodeProviderIntegrationLocation` 和 `openNewTabEditorGroup` 控制列、标签、图标和打开位置。 |
| 提交详情 | `commitDetailsView.autoCenter`、`commitDetailsView.autoScroll`、`commitDetailsView.location`、`commitDetailsView.fileView.type` 和 `commitDetailsView.fileView.fileTree.compactFolders` 控制滚动、详情位置和文件布局。 |
| 外观 | `graph.colours`、`graph.style`、`graph.uncommittedChanges`、`date.format` 和 `date.type` 控制提交图和日期显示。`enhancedAccessibility` 为文件更改添加字母标识。 |
| 文本 | `markdown` 启用行内格式。`customEmojiShortcodeMappings` 添加表情符号短代码映射。`fileEncoding` 指定历史文件的解码方式，详见[支持的编码](https://github.com/ashtuchkin/iconv-lite/wiki/Supported-Encodings)。 |
| 操作 | `contextMenuActionsVisibility`、`keyboardShortcut.*` 和 `dialog.*` 分别配置右键菜单、快捷键和对话框默认值。启用 `dialog.rebase.launchInteractiveRebase` 后，变基对话框默认选中**任务编辑器**，而非新终端。 |
| 仓库 | `maxDepthOfRepoSearch`、`repositoryDropdownOrder` 和 `openToTheRepoOfTheActiveTextEditorDocument` 控制仓库搜索深度、排序和初始打开的仓库。 |
| 加载 | `repository.commits.initialLoad`、`repository.commits.loadMore` 和 `repository.commits.loadMoreAutomatically` 控制首次加载数量、每页数量和自动加载。`repository.commits.order` 指定 [Git 日志排序方式](https://git-scm.com/docs/git-log#_commit_ordering)。 |
| 提交显示 | `repository.commits.mute.*`、`repository.commits.showSignatureStatus` 和 `repository.useMailmap` 控制哪些提交淡化显示、是否显示签名状态以及如何映射作者身份。 |
| 头像 | `repository.commits.fetchAvatars` 默认关闭。启用后，视远程存储库而定，扩展可能会将作者和提交者的电子邮件地址发送给 GitHub、GitLab 或 Gravatar。 |
| 历史范围 | `repository.onLoad.*`、`repository.onlyFollowFirstParent`、`repository.includeCommitsMentionedByReflogs`、`repository.showCommitsOnlyReferencedByTags` 和 `repository.simplifyByDecoration` 控制初始定位和历史范围。 |
| 可见性 | `repository.showRemoteBranches`、`repository.showRemoteHeads`、`repository.showStashes`、`repository.showTags`、`repository.showUncommittedChanges` 和 `repository.showUntrackedFiles` 控制显示哪些内容。 |
| 抓取与签名 | `repository.fetchAndPrune` 在抓取时清理失效的远程跟踪引用。`repository.fetchAndPruneTags` 还会删除远程存储库中不存在的本地标记。有多个远程存储库时请谨慎使用。`repository.sign.commits` 和 `repository.sign.tags` 分别启用提交和标记签名。 |
| 工具 | `integratedTerminalShell` 指定终端使用的 Shell。VS Code 的独立设置 `git.path` 指定 Git 可执行文件的路径。 |

在**仓库设置**中，可以管理远程存储库、抓取并清理失效引用、配置议题链接，以及设置如何在 Bitbucket、GitHub 或 GitLab 上创建拉取请求。使用 `git-graph.customPullRequestProviders` 可配置[自定义拉取请求提供程序](https://github.com/hansu/vscode-git-graph/wiki/Configuring-a-custom-Pull-Request-Provider)。还可以将仓库配置导出到文件，与团队共享。

## 命令

在命令面板中搜索 **Git Graph**。部分命令只在对应的右键菜单或编辑器中可用。

| 命令 ID | 操作 |
| --- | --- |
| `git-graph.view` | 在配置的位置打开提交图。 |
| `git-graph.viewInEditor` | 在编辑器中打开提交图。 |
| `git-graph.viewInPanel` | 在面板中打开提交图。 |
| `git-graph.openWithPathFilter` | 按资源管理器中选中的路径筛选提交图。 |
| `git-graph.openFile` | 从 Git Graph 差异视图打开工作区文件。 |
| `git-graph.addGitRepository` | 添加 Git 仓库。 |
| `git-graph.removeGitRepository` | 从 Git Graph 中移除仓库。 |
| `git-graph.fetch` | 打开提交图并从远程存储库抓取。 |
| `git-graph.clearAvatarCache` | 清除头像缓存。 |
| `git-graph.resumeWorkspaceCodeReview` | 继续工作区中的指定代码审查。 |
| `git-graph.endSpecificWorkspaceCodeReview` | 结束工作区中的指定代码审查。 |
| `git-graph.endAllWorkspaceCodeReviews` | 结束工作区中的所有代码审查。 |
| `git-graph.version` | 获取版本信息。 |

## 发行说明与致谢

发行说明见[更改日志](CHANGELOG.md)。感谢 Git Graph 的所有贡献者。项目使用了 [GitHub Octicons](https://octicons.github.com/)（[许可证](https://github.com/primer/octicons/blob/master/LICENSE)）和 [Icons8](https://icons8.com/icon/pack/free-icons/ios11)（[许可证](https://icons8.com/license)）的图标。
