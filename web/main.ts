const HISTORY_REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

class GitGraphView {
	private gitRepos: GG.GitRepoSet;
	private workspaceFolderPaths = initialState.workspaceFolderPaths;
	private gitBranches: ReadonlyArray<string> = [];
	private gitBranchHead: string | null = null;
	private gitConfig: GG.GitRepoConfig | null = null;
	private gitRemotes: ReadonlyArray<string> = [];
	private gitStashes: ReadonlyArray<GG.GitStash> = [];
	private gitTags: ReadonlyArray<string> = [];
	private commits: GG.GitCommit[] = [];
	private commitHead: string | null = null;
	private commitLookup: { [hash: string]: number } = {};
	private onlyFollowFirstParent: boolean = false;
	private avatars: AvatarImageCollection = {};
	private currentBranches: string[] | null = null;
	private currentAuthors: string[] | null = null;

	private currentRepo!: string;
	private currentRepoLoading: boolean = true;
	private currentRepoRefreshState: {
		inProgress: boolean;
		hard: boolean;
		loadRepoInfoRefreshId: number;
		loadCommitsRefreshId: number;
		repoInfoChanges: boolean;
		configChanges: boolean;
		requestingRepoInfo: boolean;
		requestingConfig: boolean;
	};
	private loadViewTo: GG.LoadGitGraphViewTo = null;

	private readonly graph: Graph;
	private readonly config: Config;

	private moreCommitsAvailable: boolean = false;
	private expandedCommit: ExpandedCommit | null = null;
	private selectedCommits: Set<string> = new Set();
	private maxCommits: number;
	private scrollTop = 0;
	private renderedGitBranchHead: string | null = null;

	private lastScrollToStash: {
		time: number,
		hash: string | null
	} = { time: 0, hash: null };

	private pendingRebaseTodo: {
		repo: string;
		obj: string;
		actionOn: GG.RebaseActionOn;
		signoff: boolean;
	} | null = null;

	public readonly findWidget: FindWidget;
	private commitWindow: CommitWindow | null = null;
	private windowFrame: number | null = null;
	private displayedRefreshId: number | undefined;
	private readonly settingsWidget: SettingsWidget;
	private readonly repoDropdown: Dropdown;
	private readonly branchDropdown: Dropdown;
	private readonly pathFilterDropdown: Dropdown;
	public readonly pathSuggestions = new PathSuggestions(() => this.currentRepo);
	private readonly authorDropdown: Dropdown;
	public readonly historyWidget: HistoryWidget;
	private historyRoot: string | null = null;
	private pendingSearchHash: string | null = null;
	private pendingFindHash: string | null = null;

	private readonly viewElem: HTMLElement;
	private readonly controlsElem: HTMLElement;
	private readonly tableElem: HTMLElement;
	private tableColHeadersElem: HTMLElement | null;
	private readonly footerElem: HTMLElement;
	private readonly showRemoteBranchesElem: HTMLInputElement;
	private readonly simplifyByDecorationElem: HTMLInputElement;
	private readonly refreshBtnElem: HTMLElement;

	constructor(viewElem: HTMLElement, prevState: WebViewState | null) {
		this.gitRepos = initialState.repos;
		this.config = initialState.config;
		this.maxCommits = this.config.initialLoadCommits;
		this.viewElem = viewElem;
		this.currentRepoRefreshState = {
			inProgress: false,
			hard: true,
			loadRepoInfoRefreshId: initialState.loadRepoInfoRefreshId,
			loadCommitsRefreshId: initialState.loadCommitsRefreshId,
			repoInfoChanges: false,
			configChanges: false,
			requestingRepoInfo: false,
			requestingConfig: false
		};

		this.controlsElem = document.getElementById('controls')!;
		this.tableElem = document.getElementById('commitTable')!;
		this.tableColHeadersElem = document.getElementById('tableColHeaders')!;
		this.footerElem = document.getElementById('footer')!;

		viewElem.focus();

		this.graph = new Graph('commitGraph', viewElem, this.config.graph, this.config.mute);

		this.repoDropdown = new Dropdown('repoDropdown', true, false, localize('Repos'), (values) => {
			this.loadRepo(values[0]);
		});

		this.branchDropdown = new Dropdown('branchDropdown', false, true, localize('Branches'), (values) => {
			this.currentBranches = values;
			this.reloadFilteredCommits();
		}, this.config.singleBranchSelect, null, (branch) => this.toggleBranchVisibility(branch));
		this.authorDropdown = new Dropdown('authorDropdown', false, true, localize('Authors'), (values) => {
			this.currentAuthors = values;
			this.reloadFilteredCommits();
		}, this.config.singleAuthorSelect);
		this.historyWidget = new HistoryWidget({
			repo: () => this.currentRepo,
			jump: hash => this.jumpToHistory(hash)
		});
		this.showRemoteBranchesElem = <HTMLInputElement>document.getElementById('showRemoteBranchesCheckbox')!;
		this.showRemoteBranchesElem.addEventListener('change', () => {
			this.saveRepoStateValue(this.currentRepo, 'showRemoteBranchesV2', this.showRemoteBranchesElem.checked ? GG.BooleanOverride.Enabled : GG.BooleanOverride.Disabled);
			this.refresh(true);
		});
		this.simplifyByDecorationElem = <HTMLInputElement>document.getElementById('simplifyByDecorationCheckbox')!;
		this.simplifyByDecorationElem.addEventListener('change', () => {
			this.saveRepoStateValue(this.currentRepo, 'simplifyByDecoration', this.simplifyByDecorationElem.checked ? GG.BooleanOverride.Enabled : GG.BooleanOverride.Disabled);
			this.refresh(true);
		});

		this.pathFilterDropdown = new Dropdown('pathFilterDropdown', false, false, localize('Paths'), (values) => {
			this.handlePathFilterChange(values[0]);
		}, false, {
			placeholder: localize('File, folder or pattern...'),
			suggestions: this.pathSuggestions,
			value: () => this.resolvePathFilter() ?? '',
			submit: input => {
				const root = this.currentRepo.replace(/\\/g, '/').replace(/\/$/, '');
				const windows = /^(?:[a-z]:|\/\/)/i.test(root);
				let value = input.trim().replace(/^"(.*)"$/, '$1');
				if (windows) value = value.replace(/\\/g, '/');
				if (/^(?:[a-z]:)?\//i.test(value)) {
					const prefix = root + '/';
					if (!(windows ? value.toLowerCase().startsWith(prefix.toLowerCase()) : value.startsWith(prefix))) {
						return localize('Choose a path inside the current repository.');
					}
					value = value.slice(prefix.length);
				}
				value = value.replace(/^(?:\.\/)+/, '');
				if (value && value === this.resolvePathFilter()) return null;
				if (value.includes(',') || value === PATH_FILTER_WS_ALL) return localize('Enter only one path or pattern.');
				if (value.split('/').includes('..')) return localize('Use a repository-relative path without parent directory segments.');
				if ((value || null) !== this.gitRepos[this.currentRepo].pathFilter) {
					this.handlePathFilterChange(value);
					this.restorePathFilterState(this.currentRepo);
				}
				return null;
			}
		});

		this.refreshBtnElem = document.getElementById('refreshBtn')!;
		this.refreshBtnElem.addEventListener('click', () => {
			if (!this.refreshBtnElem.classList.contains(CLASS_REFRESHING)) {
				this.refresh(true, true);
			}
		});
		this.renderRefreshButton();

		this.findWidget = new FindWidget(this);
		const settingsBtn = document.getElementById('settingsBtn')!;
		this.settingsWidget = new SettingsWidget(this, settingsBtn);

		alterClass(document.body, CLASS_BRANCH_LABELS_ALIGNED_TO_GRAPH, this.config.referenceLabels.branchLabelsAlignedToGraph);
		alterClass(document.body, CLASS_TAG_LABELS_RIGHT_ALIGNED, this.config.referenceLabels.tagLabelsOnRight);

		this.observeWindowSizeChanges();
		this.observeWebviewStyleChanges();
		this.observeViewScroll();
		this.observeKeyboardEvents();
		this.observeUrls();
		this.observeTableEvents();
		document.addEventListener('visibilitychange', () => {
			if (document.hidden) this.flushState();
		});
		window.addEventListener('pagehide', () => this.flushState());

		if (prevState && !prevState.currentRepoLoading && typeof this.gitRepos[prevState.currentRepo] !== 'undefined') {
			this.currentRepo = prevState.currentRepo;
			this.currentBranches = prevState.currentBranches;
			this.currentAuthors = prevState.currentAuthors;
			this.historyRoot = prevState.historyRoot ?? null;
			this.maxCommits = prevState.maxCommits;
			this.expandedCommit = prevState.expandedCommit;
			this.gitConfig = prevState.gitConfig;
			this.selectedCommits = new Set(prevState.selectedCommits || []);
			this.loadRepoInfo(prevState.gitBranches, prevState.gitBranchHead, prevState.gitRemotes, prevState.gitStashes, true);
			this.loadCommits(prevState.commits, prevState.commitHead, prevState.gitTags, prevState.moreCommitsAvailable, prevState.onlyFollowFirstParent);
			this.findWidget.restoreState(prevState.findWidget);
			this.settingsWidget.restoreState(prevState.settingsWidget);
			this.showRemoteBranchesElem.checked = getShowRemoteBranches(this.gitRepos[prevState.currentRepo].showRemoteBranchesV2);
			this.simplifyByDecorationElem.checked = getSimplifyByDecoration(this.gitRepos[prevState.currentRepo].simplifyByDecoration);
			this.restorePathFilterState(prevState.currentRepo);
		}

		let loadViewTo = initialState.loadViewTo;
		if (loadViewTo === null && prevState && prevState.currentRepoLoading && typeof prevState.currentRepo !== 'undefined') {
			loadViewTo = { repo: prevState.currentRepo };
		}

		if (!this.loadRepos(this.gitRepos, initialState.lastActiveRepo, loadViewTo)) {
			if (prevState) {
				this.scrollTop = prevState.scrollTop;
				this.viewElem.scroll(0, this.scrollTop);
			}
			this.requestLoadRepoInfoAndCommits(false, false);
		}

		const currentBtn = document.getElementById('currentBtn')!, fetchBtn = document.getElementById('fetchBtn')!, findBtn = document.getElementById('findBtn')!, terminalBtn = document.getElementById('terminalBtn')!;
		currentBtn.innerHTML = SVG_ICONS.current;
		currentBtn.addEventListener('click', () => {
			if (this.commitHead) {
				this.scrollToCommit(this.commitHead, true, true);
			}
		});
		fetchBtn.title = this.config.fetchAndPrune ? localize('Fetch & Prune from Remote(s)') : localize('Fetch from Remote(s)');
		fetchBtn.innerHTML = SVG_ICONS.download;
		fetchBtn.addEventListener('click', () => this.fetchFromRemotesAction());
		findBtn.innerHTML = SVG_ICONS.search;
		findBtn.addEventListener('click', () => this.findWidget.show(true));
		settingsBtn.innerHTML = SVG_ICONS.gear;
		settingsBtn.addEventListener('click', () => this.settingsWidget.toggle(this.currentRepo));
		terminalBtn.innerHTML = SVG_ICONS.terminal;
		terminalBtn.addEventListener('click', () => {
			runAction({
				command: 'openTerminal',
				repo: this.currentRepo,
				name: this.gitRepos[this.currentRepo].name || getRepoName(this.currentRepo)
			}, localize('Opening Terminal'));
		});
	}


	/* Loading Data */

	public loadRepos(repos: GG.GitRepoSet, lastActiveRepo: string | null, loadViewTo: GG.LoadGitGraphViewTo, workspaceFolderPaths = this.workspaceFolderPaths) {
		const previousPath = this.currentRepo && this.resolvePathFilter();
		this.workspaceFolderPaths = workspaceFolderPaths;
		this.gitRepos = repos;
		this.saveState();

		let newRepo: string;
		if (loadViewTo !== null && this.currentRepo !== loadViewTo.repo && typeof repos[loadViewTo.repo] !== 'undefined') {
			newRepo = loadViewTo.repo;
		} else if (typeof repos[this.currentRepo] === 'undefined') {
			newRepo = lastActiveRepo !== null && typeof repos[lastActiveRepo] !== 'undefined'
				? lastActiveRepo
				: getSortedRepositoryPaths(repos, this.config.repoDropdownOrder)[0];
		} else {
			newRepo = this.currentRepo;
		}

		alterClass(this.controlsElem, 'singleRepo', Object.keys(repos).length === 1);
		this.renderRepoDropdownOptions(newRepo);

		if (loadViewTo !== null) {
			if (loadViewTo.repo === newRepo) {
				this.loadViewTo = loadViewTo;
			} else {
				this.loadViewTo = null;
				showErrorMessage(localize('Unable to load the Git Graph View for the repository "{0}". It is not currently included in Git Graph.', loadViewTo.repo));
			}
		} else {
			this.loadViewTo = null;
		}

		if (this.loadViewTo !== null && this.loadViewTo.pathFilter !== undefined) {
			this.gitRepos[this.loadViewTo.repo].pathFilter = this.loadViewTo.pathFilter;
			sendMessage({ command: 'setRepoState', repo: this.loadViewTo.repo, state: this.gitRepos[this.loadViewTo.repo] });
		}

		if (this.currentRepo !== newRepo) {
			this.loadRepo(newRepo);
			return true;
		} else {
			this.restorePathFilterState(this.currentRepo);
			if (this.loadViewTo?.pathFilter !== undefined || previousPath !== this.resolvePathFilter()) {
				this.maxCommits = this.config.initialLoadCommits;
				this.refresh(true);
			} else {
				this.finaliseRepoLoad(false);
			}
			return false;
		}
	}

	private loadRepo(repo: string) {
		this.pathFilterDropdown.close();
		this.pendingFindHash = null;
		this.findWidget.close();
		this.historyWidget.reset();
		this.historyRoot = null;
		this.pendingSearchHash = null;
		this.currentRepo = repo;
		this.currentRepoLoading = true;
		this.showRemoteBranchesElem.checked = getShowRemoteBranches(this.gitRepos[this.currentRepo].showRemoteBranchesV2);
		this.simplifyByDecorationElem.checked = getSimplifyByDecoration(this.gitRepos[this.currentRepo].simplifyByDecoration);
		this.restorePathFilterState(this.currentRepo);
		this.maxCommits = this.config.initialLoadCommits;
		this.gitConfig = null;
		this.gitRemotes = [];
		this.gitStashes = [];
		this.gitTags = [];
		this.currentBranches = null;
		this.currentAuthors = [];
		this.renderFetchButton();
		this.closeCommitDetails(false);
		this.settingsWidget.close();
		this.saveState();
		this.refresh(true);
	}

	public showFindMatch(match: GG.FindCommitMatch | null) {
		this.pendingFindHash = null;
		if (!match || !HISTORY_REVISION.test(match.hash)) return;
		if (this.getCommitId(match.hash) !== null) {
			this.revealFindMatch(match.hash);
			return;
		}
		// The rank is in Git log records, not rendered rows (which may include stashes and HEAD).
		// A changed repository can invalidate it. Never chase the result one page at a time.
		this.pendingFindHash = match.hash;
		if (this.currentRepoRefreshState.inProgress && match.count <= this.maxCommits) return;
		this.maxCommits = Math.max(this.maxCommits, match.count);
		this.requestLoadRepoInfoAndCommits(false, true);
	}

	private revealFindMatch(hash: string) {
		if (this.getCommitId(hash) === null) {
			this.findWidget.showStaleMatch();
		} else if (workspaceState.findOpenCommitDetailsView && (this.expandedCommit?.commitHash !== hash || this.expandedCommit.compareWithHash !== null)) {
			this.openSearchResult(hash);
		} else {
			this.scrollToCommit(hash, true);
		}
	}

	private jumpToHistory(hash: string) {
		if (!HISTORY_REVISION.test(hash)) return;
		this.findWidget.close();
		this.pendingSearchHash = null;
		if (this.getCommitId(hash) !== null) {
			this.openSearchResult(hash);
			return;
		}
		// Keep the history root for subsequent pages; only the initial reveal is one-shot.
		this.reloadFilteredCommits(hash);
	}

	private openSearchResult(hash: string) {
		this.closeCommitDetails(true);
		this.ensureRows(hash);
		const row = findCommitElemWithId(getCommitElems(), this.getCommitId(hash));
		if (!row) {
			showErrorMessage(localize('This commit is no longer in the current history.'));
			return;
		}
		this.loadCommitDetails(row);
		this.scrollToCommit(hash, true, true);
	}

	private reloadFilteredCommits(searchHash: string | null = null) {
		this.pendingFindHash = null;
		this.historyRoot = searchHash;
		this.pendingSearchHash = searchHash;
		this.maxCommits = this.config.initialLoadCommits;
		this.clearCommitSelection();
		this.clearCommits();
		this.requestLoadRepoInfoAndCommits(true, true);
	}

	private restorePathFilterState(repo: string) {
		const path = this.gitRepos[repo].pathFilter;
		const options: DropdownOption[] = [{ name: localize('All'), value: SHOW_ALL_BRANCHES }];
		if (path) options.push({ name: path === PATH_FILTER_WS_ALL ? localize('Workspace (all)') : path, value: path });
		this.pathFilterDropdown.setOptions(options, [path || SHOW_ALL_BRANCHES]);
		this.updateSimplifyState();
	}

	private resolvePathFilter(): string | null {
		const path = this.gitRepos[this.currentRepo].pathFilter;
		// Resolve legacy workspace selections dynamically without rewriting the saved setting.
		return path === PATH_FILTER_WS_ALL ? this.workspaceFolderPaths[this.currentRepo]?.join(', ') || null : path;
	}

	private isPathFilterActive(): boolean {
		return this.resolvePathFilter() !== null;
	}

	private updateSimplifyState() {
		const pathActive = this.isPathFilterActive();
		this.simplifyByDecorationElem.disabled = pathActive;
		const label = document.getElementById('simplifyByDecorationControl')!;
		if (pathActive) {
			label.classList.add(CLASS_DISABLED);
		} else {
			label.classList.remove(CLASS_DISABLED);
		}
	}

	private handlePathFilterChange(selected: string) {
		this.pendingFindHash = null;
		this.pendingSearchHash = null;
		this.saveRepoStateValue(this.currentRepo, 'pathFilter', selected === SHOW_ALL_BRANCHES ? null : selected);
		this.maxCommits = this.config.initialLoadCommits;
		this.updateSimplifyState();
		this.refresh(true);
	}

	private loadRepoInfo(branchOptions: ReadonlyArray<string>, branchHead: string | null, remotes: ReadonlyArray<string>, stashes: ReadonlyArray<GG.GitStash>, isRepo: boolean) {
		// Changes to this.gitStashes are reflected as changes to the commits when loadCommits is run
		this.gitStashes = stashes;

		if (!isRepo || (!this.currentRepoRefreshState.hard && arraysStrictlyEqual(this.gitBranches, branchOptions) && this.gitBranchHead === branchHead && arraysStrictlyEqual(this.gitRemotes, remotes))) {
			this.saveState();
			this.finaliseLoadRepoInfo(false, isRepo);
			return;
		}

		// Changes to these properties must be indicated as a repository info change
		this.gitBranches = branchOptions;
		this.gitBranchHead = branchHead;
		this.gitRemotes = remotes;

		// Update the state of the fetch button
		this.renderFetchButton();

		const filterCurrentBranches = () => {
			// Configure current branches
			if (this.currentBranches !== null && !(this.currentBranches.length === 1 && this.currentBranches[0] === SHOW_ALL_BRANCHES)) {
				// Filter any branches that are currently selected, but no longer exist
				const globPatterns = this.config.customBranchGlobPatterns.map((pattern) => pattern.glob);
				this.currentBranches = this.currentBranches.filter((branch) =>
					this.gitBranches.includes(branch) || globPatterns.includes(branch) || branch === 'HEAD'
				);
			}
		};

		filterCurrentBranches();
		if (this.currentBranches === null || this.currentBranches.length === 0) {
			// No branches are currently selected
			const onRepoLoadShowCheckedOutBranch = getOnRepoLoadShowCheckedOutBranch(this.gitRepos[this.currentRepo].onRepoLoadShowCheckedOutBranch);
			const onRepoLoadShowSpecificBranches = getOnRepoLoadShowSpecificBranches(this.gitRepos[this.currentRepo].onRepoLoadShowSpecificBranches);
			this.currentBranches = [];
			if (onRepoLoadShowSpecificBranches.length > 0) {
				// Show specific branches if they exist in the repository
				const globPatterns = this.config.customBranchGlobPatterns.map((pattern) => pattern.glob);
				this.currentBranches.push(...onRepoLoadShowSpecificBranches.filter((branch) =>
					this.gitBranches.includes(branch) || globPatterns.includes(branch)
				));
			}
			if (onRepoLoadShowCheckedOutBranch && this.gitBranchHead !== null && !this.currentBranches.includes(this.gitBranchHead)) {
				// Show the checked-out branch, and it hasn't already been added as a specific branch
				this.currentBranches.push(this.gitBranchHead);
			}
			if (this.currentBranches.length === 0) {
				this.currentBranches.push(SHOW_ALL_BRANCHES);
			}
		}
		filterCurrentBranches();

		this.saveState();

		// Set up branch dropdown options
		this.branchDropdown.setOptions(this.getBranchOptions(true), this.currentBranches);
		this.authorDropdown.setOptions(this.getAuthorOptions(), this.currentAuthors);

		// Remove hidden remotes that no longer exist
		let hiddenRemotes = this.gitRepos[this.currentRepo].hideRemotes;
		let hideRemotes = hiddenRemotes.filter((hiddenRemote) => remotes.includes(hiddenRemote));
		if (hiddenRemotes.length !== hideRemotes.length) {
			this.saveRepoStateValue(this.currentRepo, 'hideRemotes', hideRemotes);
		}

		this.finaliseLoadRepoInfo(true, isRepo);
	}

	private finaliseLoadRepoInfo(repoInfoChanges: boolean, isRepo: boolean) {
		const refreshState = this.currentRepoRefreshState;
		if (refreshState.inProgress) {
			if (isRepo) {
				refreshState.repoInfoChanges = refreshState.repoInfoChanges || repoInfoChanges;
				refreshState.requestingRepoInfo = false;
				this.requestLoadCommits();
			} else {
				dialog.closeActionRunning();
				refreshState.inProgress = false;
				this.findWidget.graphFailed();
				this.loadViewTo = null;
				this.renderRefreshButton();
				sendMessage({ command: 'loadRepos', check: true });
			}
		}
	}

	private loadCommits(commits: GG.GitCommit[], commitHead: string | null, tags: ReadonlyArray<string>, moreAvailable: boolean, onlyFollowFirstParent: boolean, pathFilterActive: boolean = false) {
		// This list of tags is just used to provide additional information in the dialogs. Tag information included in commits is used for all other purposes (e.g. rendering, context menus)
		const tagsChanged = !arraysStrictlyEqual(this.gitTags, tags);
		this.gitTags = tags;

		if (!this.currentRepoLoading && !this.currentRepoRefreshState.hard && this.moreCommitsAvailable === moreAvailable && this.onlyFollowFirstParent === onlyFollowFirstParent && this.commitHead === commitHead && commits.length > 0 && arraysEqual(this.commits, commits, (a, b) =>
			a.hash === b.hash &&
			arraysStrictlyEqual(a.heads, b.heads) &&
			arraysEqual(a.tags, b.tags, (a, b) => a.name === b.name && a.annotated === b.annotated) &&
			arraysEqual(a.remotes, b.remotes, (a, b) => a.name === b.name && a.remote === b.remote) &&
			arraysStrictlyEqual(a.parents, b.parents) &&
			((a.stash === null && b.stash === null) || (a.stash !== null && b.stash !== null && a.stash.selector === b.stash.selector))
		) && this.renderedGitBranchHead === this.gitBranchHead) {

			if (this.commits[0].hash === UNCOMMITTED) {
				this.commits[0] = commits[0];
				this.saveState();
				this.renderUncommittedChanges();
				if (this.expandedCommit !== null && this.expandedCommit.commitElem !== null) {
					if (this.expandedCommit.compareWithHash === null) {
						// Commit Details View is open
						if (this.expandedCommit.commitHash === UNCOMMITTED) {
							this.requestCommitDetails(this.expandedCommit.commitHash, true);
						}
					} else {
						// Commit Comparison is open
						if (this.expandedCommit.compareWithElem !== null && (this.expandedCommit.commitHash === UNCOMMITTED || this.expandedCommit.compareWithHash === UNCOMMITTED)) {
							this.requestCommitComparison(this.expandedCommit.commitHash, this.expandedCommit.compareWithHash, true);
						}
					}
				}
			} else if (tagsChanged) {
				this.saveState();
			}
			this.finaliseLoadCommits();
			return;
		}

		const currentRepoLoading = this.currentRepoLoading;
		this.currentRepoLoading = false;
		this.moreCommitsAvailable = moreAvailable;
		this.onlyFollowFirstParent = onlyFollowFirstParent;
		this.commits = commits;
		this.commitHead = commitHead;
		this.commitLookup = {};

		let i: number, expandedCommitVisible = false, expandedCompareWithCommitVisible = false, avatarsNeeded: { [email: string]: string[] } = {}, commit;
		for (i = 0; i < this.commits.length; i++) {
			commit = this.commits[i];
			this.commitLookup[commit.hash] = i;
			if (this.expandedCommit !== null) {
				if (this.expandedCommit.commitHash === commit.hash) {
					expandedCommitVisible = true;
				} else if (this.expandedCommit.compareWithHash === commit.hash) {
					expandedCompareWithCommitVisible = true;
				}
			}
			if (this.config.fetchAvatars && typeof this.avatars[commit.email] !== 'string' && commit.email !== '') {
				if (typeof avatarsNeeded[commit.email] === 'undefined') {
					avatarsNeeded[commit.email] = [commit.hash];
				} else {
					avatarsNeeded[commit.email].push(commit.hash);
				}
			}
		}

		if (this.expandedCommit !== null && (!expandedCommitVisible || (this.expandedCommit.compareWithHash !== null && !expandedCompareWithCommitVisible))) {
			this.closeCommitDetails(false);
		}

		this.saveState();

		this.graph.loadCommits(this.commits, this.commitHead, this.commitLookup, this.onlyFollowFirstParent, pathFilterActive, this.getEffectiveHiddenBranches());
		this.render();

		if (currentRepoLoading && this.config.onRepoLoad.scrollToHead && this.commitHead !== null) {
			this.scrollToCommit(this.commitHead, true);
		}

		this.finaliseLoadCommits();
		this.requestAvatars(avatarsNeeded);
	}

	private finaliseLoadCommits() {
		const refreshState = this.currentRepoRefreshState;
		if (refreshState.inProgress) {
			dialog.closeActionRunning();

			if (dialog.isTargetDynamicSource()) {
				if (refreshState.repoInfoChanges) {
					dialog.close();
				} else {
					dialog.refresh(this.getCommits());
				}
			}

			if (contextMenu.isTargetDynamicSource()) {
				if (refreshState.repoInfoChanges) {
					contextMenu.close();
				} else {
					contextMenu.refresh(this.getCommits());
				}
			}

			refreshState.inProgress = false;
			this.renderRefreshButton();
		}

		if (this.pendingSearchHash !== null) {
			const hash = this.pendingSearchHash;
			this.pendingSearchHash = null;
			this.openSearchResult(hash);
		} else if (this.pendingFindHash !== null) {
			const hash = this.pendingFindHash;
			this.pendingFindHash = null;
			if (this.findWidget.currentHash === hash) this.revealFindMatch(hash);
		}
		this.findWidget.graphReady();
		this.finaliseRepoLoad(true);
	}

	private finaliseRepoLoad(didLoadRepoData: boolean) {
		if (this.loadViewTo !== null && this.currentRepo === this.loadViewTo.repo) {
			if (this.loadViewTo.commitDetails && (this.expandedCommit === null || this.expandedCommit.commitHash !== this.loadViewTo.commitDetails.commitHash || this.expandedCommit.compareWithHash !== this.loadViewTo.commitDetails.compareWithHash)) {
				const commitIndex = this.getCommitId(this.loadViewTo.commitDetails.commitHash);
				const compareWithIndex = this.loadViewTo.commitDetails.compareWithHash !== null ? this.getCommitId(this.loadViewTo.commitDetails.compareWithHash) : null;
				this.ensureRows(this.loadViewTo.commitDetails.commitHash, this.loadViewTo.commitDetails.compareWithHash);
				const commitElems = getCommitElems();
				const commitElem = findCommitElemWithId(commitElems, commitIndex);
				const compareWithElem = findCommitElemWithId(commitElems, compareWithIndex);

				if (commitElem !== null && (this.loadViewTo.commitDetails.compareWithHash === null || compareWithElem !== null)) {
					if (compareWithElem !== null) {
						this.loadCommitComparison(commitElem, compareWithElem);
					} else {
						this.loadCommitDetails(commitElem);
					}
				} else {
					showErrorMessage(localize('Unable to resume Code Review, it could not be found in the latest {0} commits that were loaded in this repository.', this.maxCommits));
				}
			} else if (this.loadViewTo.runCommandOnLoad) {
				switch (this.loadViewTo.runCommandOnLoad) {
					case 'fetch':
						this.fetchFromRemotesAction();
						break;
				}
			}
		}
		this.loadViewTo = null;

		if (this.gitConfig === null || (didLoadRepoData && this.currentRepoRefreshState.configChanges)) {
			this.requestLoadConfig();
		}
	}

	private clearCommits() {
		this.commitWindow = null;
		this.displayedRefreshId = undefined;
		closeDialogAndContextMenu();
		this.moreCommitsAvailable = false;
		this.commits = [];
		this.commitHead = null;
		this.commitLookup = {};
		this.renderedGitBranchHead = null;
		this.closeCommitDetails(false);
		this.saveState();
		this.graph.loadCommits(this.commits, this.commitHead, this.commitLookup, this.onlyFollowFirstParent, false, this.getEffectiveHiddenBranches());
		this.avatarElements.clear();
		this.tableElem.innerHTML = '';
		this.footerElem.innerHTML = '';
		this.renderGraph();
	}

	public processLoadRepoInfoResponse(msg: GG.ResponseLoadRepoInfo) {
		const state = this.currentRepoRefreshState;
		if (!state.inProgress || !state.requestingRepoInfo || state.loadRepoInfoRefreshId !== msg.refreshId) return;
		if (msg.error === null) {
			this.loadRepoInfo(msg.branches, msg.head, msg.remotes, msg.stashes, msg.isRepo);
		} else {
			this.displayLoadDataError(localize('Unable to load Repository Info'), msg.error);
		}
	}

	public processLoadCommitsResponse(msg: GG.ResponseLoadCommits) {
		const state = this.currentRepoRefreshState;
		if (!state.inProgress || state.loadCommitsRefreshId !== msg.refreshId) return;
		if (msg.error === null) {
			if (msg.appendFrom !== undefined && (msg.appendFrom !== this.displayedRefreshId || msg.commits.some(c => this.getCommitId(c.hash) !== null))) {
				this.requestLoadCommits();
				return;
			}
			const commits = msg.appendFrom === undefined ? msg.commits : this.commits.concat(msg.commits);
			this.displayedRefreshId = msg.refreshId;
			this.loadCommits(commits, msg.head, msg.tags, msg.moreCommitsAvailable, msg.onlyFollowFirstParent, msg.pathFilterActive);
		} else {
			const error = this.gitBranches.length === 0 && msg.error.indexOf('bad revision \'HEAD\'') > -1
				? localize('There are no commits in this repository.')
				: msg.error;
			this.displayLoadDataError(localize('Unable to load Commits'), error);
		}
	}

	public processLoadConfig(msg: GG.ResponseLoadConfig) {
		if (msg.repo !== this.currentRepo) return;
		this.currentRepoRefreshState.requestingConfig = false;
		if (msg.config !== null) {
			this.gitConfig = msg.config;
			this.saveState();

			this.renderCdvExternalDiffBtn();
		}
		this.settingsWidget.refresh();
		this.authorDropdown.setOptions(this.getAuthorOptions(), this.currentAuthors);
	}

	private displayLoadDataError(message: string, reason: string) {
		this.pendingFindHash = null;
		this.pendingSearchHash = null;
		this.clearCommits();
		this.currentRepoRefreshState.inProgress = false;
		this.findWidget.graphFailed();
		this.loadViewTo = null;
		this.renderRefreshButton();
		dialog.showError(message, reason, localize('Retry'), () => {
			this.refresh(true);
		});
	}

	private readonly avatarElements = new Map<string, HTMLElement[]>();
	private readonly pendingAvatars = new Set<string>();

	private indexAvatars() {
		this.avatarElements.clear();
		if (!this.config.fetchAvatars) return;
		this.tableElem.querySelectorAll<HTMLElement>('.avatar[data-email]').forEach(elem => {
			const email = elem.dataset.email!;
			const elements = this.avatarElements.get(email);
			if (elements) elements.push(elem);
			else this.avatarElements.set(email, [elem]);
		});
	}

	public loadAvatar(email: string, image: string) {
		if (this.avatars[email] === image) return;
		this.avatars[email] = image;
		if (!this.avatarElements.has(email)) return;
		if (this.pendingAvatars.size === 0) {
			requestAnimationFrame(() => {
				for (const key of this.pendingAvatars) {
					for (const elem of this.avatarElements.get(key) || []) {
						const img = document.createElement('img');
						img.className = 'avatarImg';
						img.src = this.avatars[key];
						elem.replaceChildren(img);
					}
				}
				this.pendingAvatars.clear();
			});
		}
		this.pendingAvatars.add(email);
	}


	/* Getters */

	public getBranches(): ReadonlyArray<string> {
		return this.gitBranches;
	}

	public getBranchOptions(includeShowAll?: boolean): ReadonlyArray<DialogSelectInputOption> {
		const options: DialogSelectInputOption[] = [];
		if (includeShowAll) options.push({ name: localize('Show All'), value: SHOW_ALL_BRANCHES });
		options.push({ name: 'HEAD', value: 'HEAD' });
		for (let i = 0; i < this.config.customBranchGlobPatterns.length; i++) {
			options.push({ name: `${localize('Glob:')} ` + this.config.customBranchGlobPatterns[i].name, value: this.config.customBranchGlobPatterns[i].glob });
		}
		const hiddenBranches = this.gitRepos[this.currentRepo]?.hideBranches || [];
		for (let i = 0; i < this.gitBranches.length; i++) {
			const branch = this.gitBranches[i];
			if (this.gitRemotes.some((remote) => branch === 'remotes/' + remote + '/HEAD')) continue;
			const branchRef = this.getBranchRef(branch);
			const isHidden = hiddenBranches.includes(branchRef);
			options.push({
				name: branch.indexOf('remotes/') === 0 ? branch.substring(8) : branch,
				value: branch,
				actionIcon: isHidden ? SVG_ICONS.eyeClosed : SVG_ICONS.eyeOpen,
				actionTitle: (isHidden ? `${localize('Show')} ` : `${localize('Hide')} `) + (branch.indexOf('remotes/') === 0 ? branch.substring(8) : branch),
				actionValue: branchRef
			});
		}
		return options;
	}

	public getVisibleBranchLabels(heads: ReadonlyArray<string>, remotes: ReadonlyArray<GG.GitCommitRemote>) {
		return getBranchLabels(heads, remotes, this.getEffectiveHiddenBranches());
	}

	public getEffectiveHiddenBranches(): ReadonlyArray<string> {
		const hiddenBranches = this.gitRepos[this.currentRepo]?.hideBranches || [];
		if (this.currentBranches === null) return hiddenBranches;
		const selectedRefs = this.currentBranches.map((branch) => branch === 'HEAD' ? (this.gitBranchHead !== null ? this.getBranchRef(this.gitBranchHead) : null) : this.getBranchRef(branch));
		return hiddenBranches.filter((branch) => !selectedRefs.includes(branch));
	}

	private getBranchRef(branch: string): string {
		const remote = this.gitRemotes.filter((name) => branch.startsWith('remotes/' + name + '/')).sort((a, b) => b.length - a.length)[0];
		return remote !== undefined ? 'refs/remotes/' + branch.substring(8) : 'refs/heads/' + branch;
	}

	private toggleBranchVisibility(branch: string) {
		const hiddenBranches = this.gitRepos[this.currentRepo].hideBranches || [];
		const nextHiddenBranches = hiddenBranches.includes(branch)
			? hiddenBranches.filter((hiddenBranch) => hiddenBranch !== branch)
			: hiddenBranches.concat(branch);
		this.saveRepoStateValue(this.currentRepo, 'hideBranches', nextHiddenBranches);
		this.branchDropdown.setOptions(this.getBranchOptions(true), this.currentBranches);
		this.reloadFilteredCommits();
	}
	public getAuthorOptions(): ReadonlyArray<DialogSelectInputOption> {
		const options: DialogSelectInputOption[] = [];
		options.push({ name: localize('All'), value: SHOW_ALL_BRANCHES });
		if (this.gitConfig && this.gitConfig.authors) {
			for (let i = 0; i < this!.gitConfig!.authors.length; i++) {
				const author = this!.gitConfig!.authors[i];
				options.push({ name: author.name, value: author.name });
			}
		}
		return options;
	}
	public getCommitId(hash: string) {
		return typeof this.commitLookup[hash] === 'number' ? this.commitLookup[hash] : null;
	}

	private getCommitOfElem(elem: HTMLElement) {
		let id = parseInt(elem.dataset.id!);
		if (id >= this.commits.length) return null;
		const commit = this.commits[id];
		return commit;
	}

	public getCommits(): ReadonlyArray<GG.GitCommit> {
		return this.commits;
	}

	private getPushRemote(branch: string | null = null) {
		const possibleRemotes = [];
		if (this.gitConfig !== null) {
			if (branch !== null && typeof this.gitConfig.branches[branch] !== 'undefined') {
				possibleRemotes.push(this.gitConfig.branches[branch].pushRemote, this.gitConfig.branches[branch].remote);
			}
			possibleRemotes.push(this.gitConfig.pushDefault);
		}
		possibleRemotes.push('origin');
		return possibleRemotes.find((remote) => remote !== null && this.gitRemotes.includes(remote)) || this.gitRemotes[0];
	}

	/**
	 * Get the remote that the specified branch is tracking.
	 * @param branchName - The name of the branch to get the tracking remote for
	 * @returns The name of the remote the branch is tracking, or null if not tracking any remote
	 */
	private getRemoteForBranch(branchName: string): string | null {
		if (!this.gitConfig || !this.gitConfig.branches[branchName]) {
			return null;
		}
		return this.gitConfig.branches[branchName].remote;
	}

	public getRepoConfig(): Readonly<GG.GitRepoConfig> | null {
		return this.gitConfig;
	}

	public getRepoState(repo: string): Readonly<GG.GitRepoState> | null {
		return typeof this.gitRepos[repo] !== 'undefined'
			? this.gitRepos[repo]
			: null;
	}

	public isConfigLoading(): boolean {
		return this.currentRepoRefreshState.requestingConfig;
	}


	/* Refresh */

	public refresh(hard: boolean, configChanges: boolean = false) {
		if (hard) {
			this.historyRoot = this.pendingSearchHash = null;
			this.clearCommits();
		}
		this.requestLoadRepoInfoAndCommits(hard, false, configChanges);
	}


	/* Requests */

	private requestLoadRepoInfo() {
		const repoState = this.gitRepos[this.currentRepo];
		sendMessage({
			command: 'loadRepoInfo',
			repo: this.currentRepo,
			refreshId: ++this.currentRepoRefreshState.loadRepoInfoRefreshId,
			showRemoteBranches: getShowRemoteBranches(repoState.showRemoteBranchesV2),
			simplifyByDecoration: getSimplifyByDecoration(repoState.simplifyByDecoration),
			showStashes: getShowStashes(repoState.showStashes),
			hideRemotes: repoState.hideRemotes
		});
	}

	private requestLoadCommits(append = false) {
		this.currentRepoRefreshState.loadCommitsRefreshId++;
		sendMessage(this.getCommitRequest(append));
	}

	/** A file-history jump is temporary. Find and its subsequent page loads use the toolbar filters. */
	public prepareFind(): boolean {
		if (this.historyRoot === null) return true;
		this.reloadFilteredCommits();
		return false;
	}

	public getCommitRequest(append = false): GG.RequestLoadCommits {
		const repoState = this.gitRepos[this.currentRepo];
		const root = this.historyRoot;
		return {
			command: 'loadCommits',
			repo: this.currentRepo,
			appendFrom: append ? this.displayedRefreshId : undefined,
			refreshId: this.currentRepoRefreshState.loadCommitsRefreshId,
			branches: root ? [root] : this.currentBranches === null || (this.currentBranches.length === 1 && this.currentBranches[0] === SHOW_ALL_BRANCHES) ? null : this.currentBranches,
			authors: root || this.currentAuthors === null || (this.currentAuthors.length === 1 && this.currentAuthors[0] === SHOW_ALL_BRANCHES) ? null : this.currentAuthors,
			maxCommits: this.maxCommits,
			showTags: getShowTags(repoState.showTags),
			showRemoteBranches: getShowRemoteBranches(repoState.showRemoteBranchesV2),
			headBranch: this.gitBranchHead !== null ? this.getBranchRef(this.gitBranchHead) : null,
			simplifyByDecoration: root || this.isPathFilterActive() ? false : getSimplifyByDecoration(repoState.simplifyByDecoration),
			includeCommitsMentionedByReflogs: getIncludeCommitsMentionedByReflogs(repoState.includeCommitsMentionedByReflogs),
			onlyFollowFirstParent: getOnlyFollowFirstParent(repoState.onlyFollowFirstParent),
			commitOrdering: getCommitOrdering(repoState.commitOrdering),
			remotes: this.gitRemotes,
			hideRemotes: repoState.hideRemotes,
			hideBranches: this.getEffectiveHiddenBranches(),
			branchRefs: this.gitBranches.map((branch) => this.getBranchRef(branch)),
			stashes: this.gitStashes,
			pathFilter: root ? null : this.resolvePathFilter()
		};
	}

	private requestLoadRepoInfoAndCommits(hard: boolean, skipRepoInfo: boolean, configChanges: boolean = false) {
		if (hard || !skipRepoInfo) this.findWidget.graphChanging();
		const refreshState = this.currentRepoRefreshState;
		if (refreshState.inProgress) {
			refreshState.hard = refreshState.hard || hard;
			refreshState.configChanges = refreshState.configChanges || configChanges;
			if (!skipRepoInfo) {
				// This request will trigger a loadCommit request after the loadRepoInfo request has completed.
				// Invalidate any previous commit requests in progress.
				refreshState.loadCommitsRefreshId++;
			}
		} else {
			refreshState.hard = hard;
			refreshState.inProgress = true;
			refreshState.repoInfoChanges = false;
			refreshState.configChanges = configChanges;
			refreshState.requestingRepoInfo = false;
		}

		this.renderRefreshButton();
		if (this.commits.length === 0) {
			this.tableElem.innerHTML = '<h2 id="loadingHeader">' + SVG_ICONS.loading + `${localize('Loading ...')}</h2>`;
		}

		if (skipRepoInfo) {
			if (!refreshState.requestingRepoInfo) {
				this.requestLoadCommits(!hard);
			}
		} else {
			refreshState.requestingRepoInfo = true;
			this.requestLoadRepoInfo();
		}
	}

	public requestLoadConfig() {
		this.currentRepoRefreshState.requestingConfig = true;
		sendMessage({ command: 'loadConfig', repo: this.currentRepo, remotes: this.gitRemotes });
		this.settingsWidget.refresh();
	}

	public requestCommitDetails(hash: string, refresh: boolean) {
		let commit = this.commits[this.commitLookup[hash]];
		sendMessage({
			command: 'commitDetails',
			repo: this.currentRepo,
			commitHash: hash,
			hasParents: commit.parents.length > 0,
			stash: commit.stash,
			avatarEmail: this.config.fetchAvatars && hash !== UNCOMMITTED ? commit.email : null,
			refresh: refresh
		});
	}

	public requestCommitComparison(hash: string, compareWithHash: string, refresh: boolean) {
		let commitOrder = this.getCommitOrder(hash, compareWithHash);
		sendMessage({
			command: 'compareCommits',
			repo: this.currentRepo,
			commitHash: hash, compareWithHash: compareWithHash,
			fromHash: commitOrder.from, toHash: commitOrder.to,
			refresh: refresh
		});
	}

	private requestAvatars(avatars: { [email: string]: string[] }) {
		let emails = Object.keys(avatars), remote = this.gitRemotes.length > 0 ? this.gitRemotes.includes('origin') ? 'origin' : this.gitRemotes[0] : null;
		for (let i = 0; i < emails.length; i++) {
			sendMessage({ command: 'fetchAvatar', repo: this.currentRepo, remote: remote, email: emails[i], commits: avatars[emails[i]] });
		}
	}


	/* State */

	private saveTimer: number | null = null;

	public saveState() {
		if (this.saveTimer === null) {
			this.saveTimer = window.setTimeout(() => this.flushState(), 50);
		}
	}

	private flushState() {
		if (this.saveTimer === null) return;
		window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		let expandedCommit;
		if (this.expandedCommit !== null) {
			expandedCommit = Object.assign({}, this.expandedCommit);
			expandedCommit.commitElem = null;
			expandedCommit.compareWithElem = null;
			expandedCommit.contextMenuOpen = {
				summary: false,
				fileView: -1
			};
		} else {
			expandedCommit = null;
		}

		VSCODE_API.setState({
			currentRepo: this.currentRepo,
			currentRepoLoading: this.currentRepoLoading,
			gitRepos: this.gitRepos,
			gitBranches: this.gitBranches,
			gitBranchHead: this.gitBranchHead,
			gitConfig: this.gitConfig,
			gitRemotes: this.gitRemotes,
			gitStashes: this.gitStashes,
			gitTags: this.gitTags,
			commits: this.commits,
			commitHead: this.commitHead,
			currentBranches: this.currentBranches,
			currentAuthors: this.currentAuthors,
			historyRoot: this.historyRoot,
			moreCommitsAvailable: this.moreCommitsAvailable,
			maxCommits: this.maxCommits,
			onlyFollowFirstParent: this.onlyFollowFirstParent,
			expandedCommit: expandedCommit,
			scrollTop: this.scrollTop,
			selectedCommits: Array.from(this.selectedCommits),
			findWidget: this.findWidget.getState(),
			settingsWidget: this.settingsWidget.getState()
		});
	}

	public saveRepoState() {
		this.saveState();
		sendMessage({ command: 'setRepoState', repo: this.currentRepo, state: this.gitRepos[this.currentRepo] });
	}

	private saveColumnWidths(columnWidths: GG.ColumnWidth[]) {
		this.gitRepos[this.currentRepo].columnWidths = [columnWidths[0], columnWidths[2], columnWidths[3], columnWidths[4]];
		this.saveRepoState();
	}

	private saveExpandedCommitLoading(index: number, commitHash: string, commitElem: HTMLElement, compareWithHash: string | null, compareWithElem: HTMLElement | null) {
		this.expandedCommit = {
			index: index,
			commitHash: commitHash,
			commitElem: commitElem,
			compareWithHash: compareWithHash,
			compareWithElem: compareWithElem,
			commitDetails: null,
			fileChanges: null,
			fileTree: null,
			avatar: null,
			codeReview: null,
			lastViewedFile: null,
			loading: true,
			scrollTop: {
				summary: 0,
				fileView: 0
			},
			contextMenuOpen: {
				summary: false,
				fileView: -1
			}
		};
		this.saveState();
	}

	public saveRepoStateValue<K extends keyof GG.GitRepoState>(repo: string, key: K, value: GG.GitRepoState[K]) {
		if (repo === this.currentRepo) {
			this.gitRepos[this.currentRepo][key] = value;
			this.saveRepoState();
		}
	}

	/* Multi-select Commit Management */

	private toggleCommitSelection(commitHash: string, commitElem: HTMLElement) {
		if (this.selectedCommits.has(commitHash)) {
			this.selectedCommits.delete(commitHash);
			commitElem.classList.remove('commitSelected');
		} else {
			this.selectedCommits.add(commitHash);
			commitElem.classList.add('commitSelected');
		}
	}

	private clearCommitSelection() {
		const selectedElems = document.querySelectorAll('.commitSelected');
		selectedElems.forEach(elem => elem.classList.remove('commitSelected'));
		this.selectedCommits.clear();
	}


	private selectCommitRange(fromHash: string, toHash: string) {
		const fromIndex = this.commitLookup[fromHash];
		const toIndex = this.commitLookup[toHash];

		if (fromIndex === undefined || toIndex === undefined) return;

		this.clearCommitSelection();

		// Determine the range
		const startIndex = Math.min(fromIndex, toIndex);
		const endIndex = Math.max(fromIndex, toIndex);

		// Select all commits in the range
		for (let i = startIndex; i <= endIndex; i++) {
			const commit = this.commits[i];
			if (commit) {
				this.selectedCommits.add(commit.hash);
			}
		}
		this.restoreVisibleSelection();
	}

	private getSelectedCommitsArray(): string[] {
		return Array.from(this.selectedCommits).sort((a, b) => {
			const indexA = this.commitLookup[a];
			const indexB = this.commitLookup[b];
			return indexA - indexB;
		});
	}

	private areSelectedCommitsContiguous(): boolean {
		if (this.selectedCommits.size < 2) return true;

		const sortedCommits = this.getSelectedCommitsArray();
		for (let i = 0; i < sortedCommits.length - 1; i++) {
			const currentIndex = this.commitLookup[sortedCommits[i]];
			const nextIndex = this.commitLookup[sortedCommits[i + 1]];
			if (nextIndex - currentIndex !== 1) {
				return false;
			}
		}
		return true;
	}

	private areSelectedCommitsOnCurrentBranch(): boolean {
		if (this.selectedCommits.size === 0 || !this.gitBranchHead) {
			return false;
		}

		// Find the commit that the current branch points to
		let currentBranchCommitIndex = -1;
		for (let i = 0; i < this.commits.length; i++) {
			if (this.commits[i].heads && this.commits[i].heads.includes(this.gitBranchHead)) {
				currentBranchCommitIndex = i;
				break;
			}
		}

		if (currentBranchCommitIndex === -1) {
			return false;
		}

		// Build a set of all commits that are ancestors of the current branch head
		const branchCommits = new Set<string>();
		const queue = [currentBranchCommitIndex];
		const visited = new Set<number>();

		while (queue.length > 0) {
			const index = queue.shift()!;
			if (visited.has(index)) continue;
			visited.add(index);

			const commit = this.commits[index];
			branchCommits.add(commit.hash);

			// Add parent commits to the queue
			for (const parentHash of commit.parents) {
				const parentIndex = this.commitLookup[parentHash];
				if (parentIndex !== undefined && !visited.has(parentIndex)) {
					queue.push(parentIndex);
				}
			}
		}

		// Check if all selected commits are in the branch
		for (const hash of Array.from(this.selectedCommits)) {
			if (!branchCommits.has(hash)) {
				return false;
			}
		}

		return true;
	}

	private dropCommitsPossible(): boolean {
		if (this.selectedCommits.size === 0) return false;

		for (const hash of Array.from(this.selectedCommits)) {
			const index = this.commitLookup[hash];
			if (!this.graph.dropCommitPossible(index)) {
				return false;
			}
		}
		return true;
	}

	private squashCommitsAction(target: DialogTarget & CommitTarget) {
		const selectedCommits = this.getSelectedCommitsArray();
		if (selectedCommits.length < 2) return;

		const newestCommit = selectedCommits[0];
		const newestCommitData = this.commits[this.commitLookup[newestCommit]];

		const commitsList = selectedCommits.map(hash => {
			const commitData = this.commits[this.commitLookup[hash]];
			return `<b>${abbrevCommit(hash)}</b> - ${escapeHtml(commitData.message)}`;
		}).join('<br>');

		dialog.showForm(
			`${localize('Are you sure you want to squash')} ${selectedCommits.length} ${localize('commits into one?')}<br><br>` +
			`${commitsList}`,
			[{
				type: DialogInputType.Text,
				name: localize('Commit Message'),
				default: newestCommitData.message,
				placeholder: localize('Enter the commit message for the squashed commit')
			}, { type: DialogInputType.Checkbox, name: localize('No Verify'), value: false }],
			localize('Yes, squash commits'),
			(values) => {
				const commitMessage = <string>values[0];
				const noVerify = <boolean>values[1];
				runAction({
					command: 'squashCommits',
					repo: this.currentRepo,
					commits: selectedCommits,
					commitMessage: commitMessage,
					noVerify: noVerify
				}, localize('Squashing Commits'));
				this.clearCommitSelection();
			},
			target
		);
	}

	private dropSelectedCommitsAction(target: DialogTarget) {
		const selectedCommits = this.getSelectedCommitsArray();
		if (selectedCommits.length === 0) return;

		const commitsList = selectedCommits.map(hash => {
			const commitData = this.commits[this.commitLookup[hash]];
			return `<b>${abbrevCommit(hash)}</b> - ${escapeHtml(commitData.message)}`;
		}).join('<br>');

		dialog.showConfirmation(
			localizePlural(selectedCommits.length, 'Are you sure you want to permanently drop {0} commit?', 'Are you sure you want to permanently drop {0} commits?', selectedCommits.length) + '<br><br>' + commitsList +
			(this.onlyFollowFirstParent ? `<br/><br/><i>${localize('Note: By enabling "Only follow the first parent of commits", some commits may have been hidden from the Git Graph View that could affect the outcome of performing this action.')}</i>` : ''),
			localize('Yes, drop'),
			() => {
				runAction({
					command: 'dropCommits',
					repo: this.currentRepo,
					commits: selectedCommits
				}, localize('Dropping Commits'));
				this.clearCommitSelection();
			},
			target
		);
	}

	private editCommitMessageAction(target: DialogTarget & CommitTarget) {
		const hash = target.hash;
		const commit = this.commits[this.commitLookup[hash]];

		dialog.showForm(
			`${localize('Edit commit message for')} <b><i>${abbrevCommit(hash)}</i></b>:`,
			[{
				type: DialogInputType.Text,
				name: localize('Commit Message'),
				default: commit.message,
				placeholder: localize('Enter the new commit message')
			},
			{ type: DialogInputType.Checkbox, name: localize('No Verify'), value: false }],
			localize('Update Message'),
			(values) => {
				const newMessage = <string>values[0];
				if (newMessage.trim() === '') {
					dialog.showError(localize('Commit message cannot be empty.'), null, null, null);
					return;
				}
				if (newMessage === commit.message) {
					return; // No change needed
				}
				runAction({
					command: 'editCommitMessage',
					repo: this.currentRepo,
					commitHash: hash,
					message: newMessage,
					noVerify: <boolean>values[1]
				}, localize('Editing Commit Message'));
			},
			target
		);
	}


	/* Renderers */

	private restoreVisibleSelection() {
		for (const row of Array.from(getCommitElems())) {
			const commit = this.getCommitOfElem(row);
			alterClass(row, 'commitSelected', commit !== null && this.selectedCommits.has(commit.hash));
		}
	}

	private ensureRows(...hashes: (string | null)[]) {
		const indices = hashes.map(hash => hash === null ? null : this.getCommitId(hash)).filter((i): i is number => i !== null);
		if (indices.some(i => !findCommitElemWithId(getCommitElems(), i))) this.updateWindow(indices);
	}

	private scheduleWindow() {
		if (!this.commitWindow || this.windowFrame !== null) return;
		this.windowFrame = requestAnimationFrame(() => {
			this.windowFrame = null;
			this.updateWindow();
		});
	}

	private updateWindow(pins: number[] = [], initial = false) {
		const rows = this.commitWindow;
		if (!rows) return;
		const details = this.expandedCommit;
		const expanded = details && this.getCommitId(details.commitHash);
		const compared = details?.compareWithHash ? this.getCommitId(details.compareWithHash) : null;
		if (expanded !== null) pins.push(expanded);
		if (compared !== null) pins.push(compared);
		const inline = expanded !== null && !this.isCdvDocked();
		const extra = inline ? document.getElementById('cdv')?.offsetHeight ?? 0 : 0;
		const top = this.viewElem.scrollTop - this.controlsElem.offsetHeight - (document.getElementById('tableColHeaders')?.offsetHeight ?? 0);
		if (!rows.update(top, this.viewElem.clientHeight, expanded, extra, pins)) return;
		this.indexAvatars();
		if (this.findWidget.currentHash !== null) this.findWidget.refresh();
		if (this.selectedCommits.size) this.restoreVisibleSelection();
		if (!initial) {
			this.renderGraph();
		}
	}

	private render() {
		this.renderTable();
		this.renderGraph();
	}

	private renderGraph() {
		if (typeof this.currentRepo === 'undefined') {
			// Only render the graph if a repo is loaded (or a repo is currently being loaded)
			return;
		}

		const colHeadersElem = document.getElementById('tableColHeaders');
		const cdvHeight = this.gitRepos[this.currentRepo].isCdvSummaryHidden ? 0 : this.gitRepos[this.currentRepo].cdvHeight;
		const headerHeight = colHeadersElem?.getBoundingClientRect().height ?? 0;
		const expandedCommit = this.isCdvDocked() ? null : this.expandedCommit;
		const expandedCommitElem = expandedCommit !== null ? document.getElementById('cdv') : null;

		// Update the graphs grid dimensions
		this.config.graph.grid.expandY = expandedCommitElem !== null
			? expandedCommitElem.getBoundingClientRect().height
			: cdvHeight;
		this.config.graph.grid.y = this.commitWindow?.height ?? this.config.graph.grid.y;
		this.config.graph.grid.offsetY = headerHeight + this.config.graph.grid.y / 2;
		this.graph.render(expandedCommit, this.commitWindow?.visible);
	}

	private renderTable() {
		const colVisibility = this.getColumnVisibility();
		const currentHash = this.commits.length > 0 && this.commits[0].hash === UNCOMMITTED ? UNCOMMITTED : this.commitHead;
		const vertexColours = this.graph.getVertexColours();
		const widthsAtVertices = this.config.referenceLabels.branchLabelsAlignedToGraph ? this.graph.getWidthsAtVertices() : [];
		const mutedCommits = this.graph.getMutedCommits(currentHash);
		const dimmedCommits = this.graph.getPathFilterDimmedCommits();
		const textFormatter = new TextFormatter(this.commits, this.gitRepos[this.currentRepo].issueLinkingConfig, {
			emoji: true,
			issueLinking: true,
			markdown: this.config.markdown
		});

		let html = `<tr id="tableColHeaders"><th id="tableHeaderGraphCol" class="tableColHeader" data-col="0">${localize('Graph')}</th><th class="tableColHeader" data-col="1">${localize('Description')}</th>` +
			(colVisibility.date ? `<th class="tableColHeader dateCol" data-col="2">${localize('Date')}</th>` : '') +
			(colVisibility.author ? `<th class="tableColHeader authorCol" data-col="3">${localize('Author')}</th>` : '') +
			(colVisibility.commit ? `<th class="tableColHeader" data-col="4">${localize('Commit')}</th>` : '') +
			'</tr>';

		const top = this.viewElem.scrollTop;
		this.tableElem.innerHTML = '<table><tbody>' + html + '</tbody></table>';
		this.commitWindow = new CommitWindow(this.tableElem.querySelector('tbody')!, this.commits.length, i => {
			let commit = this.commits[i];

			let message = '<span class="text">' + textFormatter.format(displayCommitMessage(commit)) + '</span>';
			let date = formatShortDate(commit.date);
			let branchLabels = this.getVisibleBranchLabels(commit.heads, commit.remotes);
			let refBranches = '', refTags = '', j, k, refName, remoteName, refActive, refHtml, branchCheckedOutAtCommit: string | null = null;

			for (j = 0; j < branchLabels.heads.length; j++) {
				refName = escapeHtml(branchLabels.heads[j].name);
				refActive = branchLabels.heads[j].name === this.gitBranchHead;
				refHtml = '<span class="gitRef head' + (refActive ? ' active' : '') + '" data-name="' + refName + '">' + SVG_ICONS.branch + '<span class="gitRefName" data-fullref="' + refName + '">' + refName + '</span>';
				for (k = 0; k < branchLabels.heads[j].remotes.length; k++) {
					remoteName = escapeHtml(branchLabels.heads[j].remotes[k]);
					refHtml += '<span class="gitRefHeadRemote" data-remote="' + remoteName + '" data-fullref="' + escapeHtml(branchLabels.heads[j].remotes[k] + '/' + branchLabels.heads[j].name) + '">' + remoteName + '</span>';
				}
				refHtml += '</span>';
				refBranches = refActive ? refHtml + refBranches : refBranches + refHtml;
				if (refActive) branchCheckedOutAtCommit = this.gitBranchHead;
			}
			for (j = 0; j < branchLabels.remotes.length; j++) {
				refName = escapeHtml(branchLabels.remotes[j].name);
				refBranches += '<span class="gitRef remote" data-name="' + refName + '" data-remote="' + (branchLabels.remotes[j].remote !== null ? escapeHtml(branchLabels.remotes[j].remote!) : '') + '">' + SVG_ICONS.branch + '<span class="gitRefName" data-fullref="' + refName + '">' + refName + '</span></span>';
			}

			for (j = 0; j < commit.tags.length; j++) {
				refName = escapeHtml(commit.tags[j].name);
				refTags += '<span class="gitRef tag" data-name="' + refName + '" data-tagtype="' + (commit.tags[j].annotated ? 'annotated' : 'lightweight') + '">' + SVG_ICONS.tag + '<span class="gitRefName" data-fullref="' + refName + '">' + refName + '</span></span>';
			}

			if (commit.stash !== null) {
				refName = escapeHtml(commit.stash.selector);
				refBranches = '<span class="gitRef stash" data-name="' + refName + '">' + SVG_ICONS.stash + '<span class="gitRefName" data-fullref="' + refName + '">' + escapeHtml(commit.stash.selector.substring(5)) + '</span></span>' + refBranches;
			}

			const commitDot = commit.hash === this.commitHead
				? '<span class="commitHeadDot" title="' + (branchCheckedOutAtCommit !== null
					? `${localize('The branch')} ` + escapeHtml('"' + branchCheckedOutAtCommit + '"') + ` ${localize('is currently checked out at this commit')}`
					: localize('This commit is currently checked out')
				) + '."></span>'
				: '';

			return '<tr class="commit' + (commit.hash === currentHash ? ' current' : '') + (mutedCommits[i] ? ' mute' : '') + (dimmedCommits[i] ? ' pathDimmed' : '') + '"' + (commit.hash !== UNCOMMITTED ? '' : ' id="uncommittedChanges"') + ' data-id="' + i + '" data-color="' + vertexColours[i] + '">' +
				(this.config.referenceLabels.branchLabelsAlignedToGraph ? '<td>' + getResizeColHtml(0) + (refBranches !== '' ? '<span style="margin-left:' + (widthsAtVertices[i] - 4) + 'px"' + refBranches.substring(5) : '') + '</td><td>' + getResizeColHtml(1) + '<span class="description">' + commitDot : '<td>' + getResizeColHtml(0) + '</td><td>' + getResizeColHtml(1) + '<span class="description">' + commitDot + refBranches) + (this.config.referenceLabels.tagLabelsOnRight ? message + refTags : refTags + message) + '</span></td>' +
				(colVisibility.date ? '<td class="dateCol text" title="' + date.title + '">' + getResizeColHtml(2) + date.formatted + '</td>' : '') +
				(colVisibility.author ? '<td class="authorCol text" title="' + escapeHtml(commit.author + ' <' + commit.email + '>') + '">' + getResizeColHtml(3) + (this.config.fetchAvatars ? '<span class="avatar" data-email="' + escapeHtml(commit.email) + '">' + (typeof this.avatars[commit.email] === 'string' ? '<img class="avatarImg" src="' + this.avatars[commit.email] + '">' : '') + '</span>' : '') + escapeHtml(commit.author) + '</td>' : '') +
				(colVisibility.commit ? '<td class="text hashCol" title="' + escapeHtml(commit.hash) + '">' + getResizeColHtml(4) + abbrevCommit(commit.hash) + '</td>' : '') +
				'</tr>';
		});
		function getResizeColHtml(col: number) {
			return (col > 0 ? '<span class="resizeCol left" data-col="' + (col - 1) + '"></span>' : '') + (col < 4 ? '<span class="resizeCol right" data-col="' + col + '"></span>' : '');
		}
		this.updateWindow([], true);
		this.viewElem.scrollTop = top;
		this.scheduleWindow();
		this.footerElem.innerHTML = this.moreCommitsAvailable ? `<div id="loadMoreCommitsBtn" class="roundedBtn">${localize('Load More Commits')}</div>` : '';
		this.makeTableResizable();
		this.renderedGitBranchHead = this.gitBranchHead;

		if (this.moreCommitsAvailable) {
			document.getElementById('loadMoreCommitsBtn')!.addEventListener('click', () => {
				this.loadMoreCommits();
			});
		}

		if (this.expandedCommit !== null) {
			const expandedCommit = this.expandedCommit, elems = getCommitElems();
			const commitElem = findCommitElemWithId(elems, this.getCommitId(expandedCommit.commitHash));
			const compareWithElem = expandedCommit.compareWithHash !== null ? findCommitElemWithId(elems, this.getCommitId(expandedCommit.compareWithHash)) : null;

			if (commitElem === null || (expandedCommit.compareWithHash !== null && compareWithElem === null)) {
				this.closeCommitDetails(false);
				this.saveState();
			} else {
				expandedCommit.index = parseInt(commitElem.dataset.id!);
				expandedCommit.commitElem = commitElem;
				expandedCommit.compareWithElem = compareWithElem;
				this.saveState();
				if (expandedCommit.compareWithHash === null) {
					// Commit Details View is open
					if (!expandedCommit.loading && expandedCommit.commitDetails !== null && expandedCommit.fileTree !== null) {
						this.showCommitDetails(expandedCommit.commitDetails, expandedCommit.fileTree, expandedCommit.avatar, expandedCommit.codeReview, expandedCommit.lastViewedFile, true);
						if (expandedCommit.commitHash === UNCOMMITTED) {
							this.requestCommitDetails(expandedCommit.commitHash, true);
						}
					} else {
						this.loadCommitDetails(commitElem);
					}
				} else {
					// Commit Comparison is open
					if (!expandedCommit.loading && expandedCommit.fileChanges !== null && expandedCommit.fileTree !== null) {
						this.showCommitComparison(expandedCommit.commitHash, expandedCommit.compareWithHash, expandedCommit.fileChanges, expandedCommit.fileTree, expandedCommit.codeReview, expandedCommit.lastViewedFile, true);
						if (expandedCommit.commitHash === UNCOMMITTED || expandedCommit.compareWithHash === UNCOMMITTED) {
							this.requestCommitComparison(expandedCommit.commitHash, expandedCommit.compareWithHash, true);
						}
					} else {
						this.loadCommitComparison(commitElem, compareWithElem!);
					}
				}
			}
		}

		if (this.config.stickyHeader) {
			this.tableColHeadersElem = document.getElementById('tableColHeaders');
			this.alignTableHeaderToControls();
		}
	}

	private renderUncommittedChanges() {
		const colVisibility = this.getColumnVisibility(), date = formatShortDate(this.commits[0].date);
		if (!document.getElementById('uncommittedChanges')) return;
		document.getElementById('uncommittedChanges')!.innerHTML = '<td></td><td><b>' + escapeHtml(displayCommitMessage(this.commits[0])) + '</b></td>' +
			(colVisibility.date ? '<td class="dateCol text" title="' + date.title + '">' + date.formatted + '</td>' : '') +
			(colVisibility.author ? '<td class="authorCol text" title="* <>">*</td>' : '') +
			(colVisibility.commit ? '<td class="text" title="*">*</td>' : '');
	}

	private renderFetchButton() {
		alterClass(this.controlsElem, CLASS_FETCH_SUPPORTED, this.gitRemotes.length > 0);
	}

	public renderRefreshButton() {
		const enabled = !this.currentRepoRefreshState.inProgress;
		this.refreshBtnElem.title = enabled ? localize('Refresh') : localize('Refreshing');
		this.refreshBtnElem.innerHTML = enabled ? SVG_ICONS.refresh : SVG_ICONS.loading;
		alterClass(this.refreshBtnElem, CLASS_REFRESHING, !enabled);
	}

	public renderTagDetails(tagName: string, commitHash: string, details: GG.GitTagDetails) {
		const textFormatter = new TextFormatter(this.commits, this.gitRepos[this.currentRepo].issueLinkingConfig, {
			commits: true,
			emoji: true,
			issueLinking: true,
			markdown: this.config.markdown,
			multiline: true,
			urls: true
		});
		dialog.showMessage(
			`${localize('Tag')} <b><i>` + escapeHtml(tagName) + '</i></b><br><span class="messageContent">' +
			`<b>${localize('Object:')} </b>` + escapeHtml(details.hash) + '<br>' +
			`<b>${localize('Commit:')} </b>` + escapeHtml(commitHash) + '<br>' +
			`<b>${localize('Tagger:')} </b>` + escapeHtml(details.taggerName) + ' &lt;<a class="' + CLASS_EXTERNAL_URL + '" href="mailto:' + escapeHtml(details.taggerEmail) + '" tabindex="-1">' + escapeHtml(details.taggerEmail) + '</a>&gt;' + (details.signature !== null ? generateSignatureHtml(details.signature) : '') + '<br>' +
			`<b>${localize('Date:')} </b>` + formatLongDate(details.taggerDate) + '<br><br>' +
			textFormatter.format(details.message) +
			'</span>'
		);
	}

	public renderRepoDropdownOptions(repo?: string) {
		this.repoDropdown.setOptions(getRepoDropdownOptions(this.gitRepos), [repo || this.currentRepo]);
	}


	/* Context Menu Generation */

	private getBranchContextMenuActions(target: DialogTarget & RefTarget): ContextMenuActions {
		const refName = target.ref, visibility = this.config.contextMenuActionsVisibility.branch;
		const isSelectedInBranchesDropdown = this.branchDropdown.isSelected(refName);

		return [[
			{
				title: localize('Checkout Branch'),
				visible: visibility.checkout && this.gitBranchHead !== refName,
				onClick: () => this.checkoutBranchAction(refName, null, null, target)
			}, {
				title: localize('Rename Branch') + ELLIPSIS,
				visible: visibility.rename,
				onClick: () => {
					dialog.showRefInput(`${localize('Enter the new name for branch')} <b><i>` + escapeHtml(refName) + '</i></b>:', refName, localize('Rename Branch'), (newName) => {
						runAction({ command: 'renameBranch', repo: this.currentRepo, oldName: refName, newName: newName }, localize('Renaming Branch'));
					}, target);
				}
			}, {
				title: localize('Create Branch') + ELLIPSIS,
				visible: visibility.createBranch,
				onClick: () => this.createBranchAction(target.hash, '', true, target)
			}, {
				title: localize('Delete Branch') + ELLIPSIS,
				visible: visibility.delete && this.gitBranchHead !== refName,
				onClick: () => {
					let remotesWithBranch = this.gitRemotes.filter(remote => this.gitBranches.includes('remotes/' + remote + '/' + refName));
					let inputs: DialogInput[] = [{ type: DialogInputType.Checkbox, name: localize('Force Delete'), value: this.config.dialogDefaults.deleteBranch.forceDelete }];
					if (remotesWithBranch.length > 0) {
						inputs.push({
							type: DialogInputType.Checkbox,
							name: localizePlural(this.gitRemotes.length, 'Delete this branch on the remote', 'Delete this branch on the remotes'),
							value: false,
							info: localizePlural(remotesWithBranch.length, 'This branch is on the remote {0}', 'This branch is on the remotes: {0}', formatCommaSeparatedList(remotesWithBranch.map((remote) => '"' + remote + '"')))
						});
					}
					dialog.showForm(`${localize('Are you sure you want to delete the branch')} <b><i>` + escapeHtml(refName) + '</i></b>?', inputs, localize('Yes, delete'), (values) => {
						runAction({ command: 'deleteBranch', repo: this.currentRepo, branchName: refName, forceDelete: <boolean>values[0], deleteOnRemotes: remotesWithBranch.length > 0 && <boolean>values[1] ? remotesWithBranch : [] }, localize('Deleting Branch'));
					}, target);
				}
			}, {
				title: localize('Merge into current branch') + ELLIPSIS,
				visible: visibility.merge && this.gitBranchHead !== refName,
				onClick: () => this.mergeAction(refName, refName, GG.MergeActionOn.Branch, target)
			}, {
				title: localize('Rebase current Branch on Branch') + ELLIPSIS,
				visible: visibility.rebase && this.gitBranchHead !== refName,
				onClick: () => this.rebaseAction(refName, refName, GG.RebaseActionOn.Branch, target)
			}, {
				title: localize('Push Branch') + ELLIPSIS,
				visible: visibility.push && this.gitRemotes.length > 0,
				onClick: () => {
					const multipleRemotes = this.gitRemotes.length > 1;
					const inputs: DialogInput[] = [
						{ type: DialogInputType.Checkbox, name: localize('Set Upstream'), value: true },
						{ type: DialogInputType.Checkbox, name: localize('No Verify'), value: false },
						{
							type: DialogInputType.Radio,
							name: localize('Push Mode'),
							options: [
								{ name: localize('Normal'), value: GG.GitPushBranchMode.Normal },
								{ name: localize('Force With Lease'), value: GG.GitPushBranchMode.ForceWithLease },
								{ name: localize('Force'), value: GG.GitPushBranchMode.Force }
							],
							default: GG.GitPushBranchMode.Normal
						}
					];

					if (multipleRemotes) {
						inputs.unshift({
							type: DialogInputType.Select,
							name: localize('Push to Remote(s)'),
							defaults: [this.getPushRemote(refName)],
							options: this.gitRemotes.map((remote) => ({ name: remote, value: remote })),
							multiple: true
						});
					}

					dialog.showForm(`${localize('Are you sure you want to push the branch')} <b><i>` + escapeHtml(refName) + '</i></b>' + (multipleRemotes ? '' : ` ${localize('to the remote')} <b><i>` + escapeHtml(this.gitRemotes[0]) + '</i></b>') + '?', inputs, localize('Yes, push'), (values) => {
						const remotes = multipleRemotes ? <string[]>values.shift() : [this.gitRemotes[0]];
						const setUpstream = <boolean>values[0];
						const noVerify = <boolean>values[1];
						runAction({
							command: 'pushBranch',
							repo: this.currentRepo,
							branchName: refName,
							remotes: remotes,
							setUpstream: setUpstream,
							mode: <GG.GitPushBranchMode>values[2],
							noVerify: noVerify,
							willUpdateBranchConfig: setUpstream && remotes.length > 0 && (this.gitConfig === null || typeof this.gitConfig.branches[refName] === 'undefined' || this.gitConfig.branches[refName].remote !== remotes[remotes.length - 1])
						}, localize('Pushing Branch'));
					}, target);
				}
			}, {
				title: localize('Pull Branch') + ELLIPSIS,
				visible: visibility.pull && this.gitRemotes.length > 0,
				onClick: () => {
					const trackingRemote = this.getRemoteForBranch(refName);
					if (!trackingRemote) {
						dialog.showError(`${localize('Cannot pull branch')} <b><i>` + escapeHtml(refName) + `</i></b> ${localize('because it is not tracking a remote branch. You may need to set an upstream branch first.')}`, localize('Pull Branch'), null, null);
						return;
					}
					dialog.showForm(`${localize('Are you sure you want to update the local branch')} <b><i>` + escapeHtml(refName) + `</i></b> ${localize('with the latest changes from')} <b><i>` + escapeHtml(trackingRemote + '/' + refName) + '</i></b>?', [{
						type: DialogInputType.Checkbox,
						name: localize('Force Update'),
						value: this.config.dialogDefaults.fetchIntoLocalBranch.forceFetch,
						info: localize('Force the local branch to be reset to the remote branch (discard local commits).')
					}], localize('Yes, update'), (values) => {
						runAction({ command: 'fetchIntoLocalBranch', repo: this.currentRepo, remote: trackingRemote, remoteBranch: refName, localBranch: refName, force: <boolean>values[0] }, localize('Updating Branch'));
					}, target);
				}
			}
		], [
			this.getViewIssueAction(refName, visibility.viewIssue, target),
			{
				title: localize('Create Pull Request') + ELLIPSIS,
				visible: visibility.createPullRequest && this.gitRepos[this.currentRepo].pullRequestConfig !== null,
				onClick: () => {
					const config = this.gitRepos[this.currentRepo].pullRequestConfig;
					if (config === null) return;
					dialog.showCheckbox(`${localize('Are you sure you want to create a Pull Request for branch')} <b><i>` + escapeHtml(refName) + '</i></b>?', localize('Push branch before creating the Pull Request'), true, localize('Yes, create Pull Request'), (push) => {
						runAction({ command: 'createPullRequest', repo: this.currentRepo, config: config, sourceRemote: config.sourceRemote, sourceOwner: config.sourceOwner, sourceRepo: config.sourceRepo, sourceBranch: refName, push: push }, localize('Creating Pull Request'));
					}, target);
				}
			}
		], [
			{
				title: localize('Create Archive'),
				visible: visibility.createArchive,
				onClick: () => {
					runAction({ command: 'createArchive', repo: this.currentRepo, ref: refName }, localize('Creating Archive'));
				}
			},
			{
				title: localize('Select in Branches Dropdown'),
				visible: visibility.selectInBranchesDropdown && (!isSelectedInBranchesDropdown || this.branchDropdown.isShowAllSelected()),
				onClick: (e) => this.branchDropdown.selectOption(refName, e)
			},
			{
				title: localize('Unselect in Branches Dropdown'),
				visible: visibility.unselectInBranchesDropdown && isSelectedInBranchesDropdown,
				onClick: () => this.branchDropdown.unselectOption(refName)
			}
		], [
			{
				title: localize('Copy Branch Name to Clipboard'),
				visible: visibility.copyName,
				onClick: () => {
					sendMessage({ command: 'copyToClipboard', type: 'Branch Name', data: refName });
				}
			}
		]];
	}

	private getMultiSelectCommitContextMenuActions(target: DialogTarget & CommitTarget): ContextMenuActions {
		const visibility = this.config.contextMenuActionsVisibility.commit;
		const multiSelectActions: ContextMenuAction[] = [];

		// Squash option (requires contiguous commits)
		if (this.areSelectedCommitsContiguous() && this.areSelectedCommitsOnCurrentBranch()) {
			multiSelectActions.push({
				title: localize('Squash Selected Commits') + ELLIPSIS,
				visible: true,
				onClick: () => this.squashCommitsAction(target)
			});
		}

		// Drop option (check if all selected commits can be dropped)
		if (this.dropCommitsPossible() && this.areSelectedCommitsOnCurrentBranch()) {
			multiSelectActions.push({
				title: localize('Drop Selected Commits') + ELLIPSIS,
				visible: visibility.drop,
				onClick: () => this.dropSelectedCommitsAction(target)
			});
		}

		return multiSelectActions.length > 0 ? [multiSelectActions] : [];
	}

	private getCommitContextMenuActions(target: DialogTarget & CommitTarget): ContextMenuActions {
		const hash = target.hash, visibility = this.config.contextMenuActionsVisibility.commit;
		const commit = this.commits[this.commitLookup[hash]];
		let actions: ContextMenuActions = [];

		return [...actions, [
			{
				title: localize('Add Tag') + ELLIPSIS,
				visible: visibility.addTag,
				onClick: () => this.addTagAction(hash, '', this.config.dialogDefaults.addTag.type, '', null, target)
			}, {
				title: localize('Create Branch') + ELLIPSIS,
				visible: visibility.createBranch,
				onClick: () => this.createBranchAction(hash, '', this.config.dialogDefaults.createBranch.checkout, target)
			}
		], [
			{
				title: localize('Checkout') + (globalState.alwaysAcceptCheckoutCommit ? '' : ELLIPSIS),
				visible: visibility.checkout,
				onClick: () => {
					const checkoutCommit = () => runAction({ command: 'checkoutCommit', repo: this.currentRepo, commitHash: hash }, localize('Checking out Commit'));
					if (globalState.alwaysAcceptCheckoutCommit) {
						checkoutCommit();
					} else {
						dialog.showCheckbox(`${localize('Are you sure you want to checkout commit')} <b><i>` + abbrevCommit(hash) + `</i></b>${localize('? This will result in a \'detached HEAD\' state.')}`, localize('Always Accept'), false, localize('Yes, checkout'), (alwaysAccept) => {
							if (alwaysAccept) {
								updateGlobalViewState('alwaysAcceptCheckoutCommit', true);
							}
							checkoutCommit();
						}, target);
					}
				}
			}, {
				title: localize('Cherry Pick') + ELLIPSIS,
				visible: visibility.cherrypick,
				onClick: () => {
					const isMerge = commit.parents.length > 1;
					let inputs: DialogInput[] = [];
					if (isMerge) {
						let options = commit.parents.map((hash, index) => ({
							name: abbrevCommit(hash) + (typeof this.commitLookup[hash] === 'number' ? ': ' + this.commits[this.commitLookup[hash]].message : ''),
							value: (index + 1).toString()
						}));
						inputs.push({
							type: DialogInputType.Select,
							name: localize('Parent Hash'),
							options: options,
							default: '1',
							info: localize('Choose the parent hash on the main branch, to cherry pick the commit relative to.')
						});
					}
					inputs.push({
						type: DialogInputType.Checkbox,
						name: localize('Record Origin'),
						value: this.config.dialogDefaults.cherryPick.recordOrigin,
						info: localize('Record that this commit was the origin of the cherry pick by appending a line to the original commit message that states "(cherry picked from commit ...​)".')
					}, {
						type: DialogInputType.Checkbox,
						name: localize('No Commit'),
						value: this.config.dialogDefaults.cherryPick.noCommit,
						info: localize('Cherry picked changes will be staged but not committed, so that you can select and commit specific parts of this commit.')
					});

					dialog.showForm(`${localize('Are you sure you want to cherry pick commit')} <b><i>` + abbrevCommit(hash) + '</i></b>?', inputs, localize('Yes, cherry pick'), (values) => {
						let parentIndex = isMerge ? parseInt(<string>values.shift()) : 0;
						runAction({
							command: 'cherrypickCommit',
							repo: this.currentRepo,
							commitHash: hash,
							parentIndex: parentIndex,
							recordOrigin: <boolean>values[0],
							noCommit: <boolean>values[1]
						}, localize('Cherry picking Commit'));
					}, target);
				}
			}, {
				title: localize('Revert') + ELLIPSIS,
				visible: visibility.revert,
				onClick: () => {
					if (commit.parents.length > 1) {
						let options = commit.parents.map((hash, index) => ({
							name: abbrevCommit(hash) + (typeof this.commitLookup[hash] === 'number' ? ': ' + this.commits[this.commitLookup[hash]].message : ''),
							value: (index + 1).toString()
						}));
						dialog.showSelect(`${localize('Are you sure you want to revert merge commit')} <b><i>` + abbrevCommit(hash) + `</i></b>${localize('? Choose the parent hash on the main branch, to revert the commit relative to:')}`, '1', options, localize('Yes, revert'), (parentIndex) => {
							runAction({ command: 'revertCommit', repo: this.currentRepo, commitHash: hash, parentIndex: parseInt(parentIndex) }, localize('Reverting Commit'));
						}, target);
					} else {
						dialog.showConfirmation(`${localize('Are you sure you want to revert commit')} <b><i>` + abbrevCommit(hash) + '</i></b>?', localize('Yes, revert'), () => {
							runAction({ command: 'revertCommit', repo: this.currentRepo, commitHash: hash, parentIndex: 0 }, localize('Reverting Commit'));
						}, target);
					}
				}
			}, {
				title: localize('Edit Message') + ELLIPSIS,
				visible: visibility.editMessage && this.areSelectedCommitsOnCurrentBranch(),
				onClick: () => this.editCommitMessageAction(target)
			}, {
				title: localize('Reset Last Commit') + ELLIPSIS,
				visible: visibility.undo && hash === this.commitHead,
				onClick: () => {
					dialog.showConfirmation(localize('Are you sure you want to reset the last commit? This will keep all changes from the commit as uncommitted changes.'), localize('Yes, reset the last commit'), () => {
						runAction({ command: 'undoLastCommit', repo: this.currentRepo }, localize('Resetting Last Commit'));
					}, target);
				}
			}, {
				title: localize('Drop') + ELLIPSIS,
				visible: visibility.drop && this.graph.dropCommitPossible(this.commitLookup[hash]),
				onClick: () => {
					dialog.showConfirmation(`${localize('Are you sure you want to permanently drop commit')} <b><i>` + abbrevCommit(hash) + '</i></b>?' + (this.onlyFollowFirstParent ? `<br/><i>${localize('Note: By enabling "Only follow the first parent of commits", some commits may have been hidden from the Git Graph View that could affect the outcome of performing this action.')}</i>` : ''), localize('Yes, drop'), () => {
						runAction({ command: 'dropCommit', repo: this.currentRepo, commitHash: hash }, localize('Dropping Commit'));
					}, target);
				}
			}
		], [
			{
				title: localize('Merge into current branch') + ELLIPSIS,
				visible: visibility.merge,
				onClick: () => this.mergeAction(hash, abbrevCommit(hash), GG.MergeActionOn.Commit, target)
			}, {
				title: localize('Rebase') + ELLIPSIS,
				visible: visibility.rebase,
				onClick: () => this.rebaseAction(hash, abbrevCommit(hash), GG.RebaseActionOn.Commit, target)
			}, {
				title: localize('Reset current branch to this Commit') + ELLIPSIS,
				visible: visibility.reset,
				onClick: () => {
					dialog.showSelect(`${localize('Are you sure you want to reset')} ` + (this.gitBranchHead !== null ? '<b><i>' + escapeHtml(this.gitBranchHead) + `</i></b> ${localize('(the current branch)')}` : localize('the current branch')) + ` ${localize('to commit')} <b><i>` + abbrevCommit(hash) + '</i></b>?', this.config.dialogDefaults.resetCommit.mode, [
						{ name: localize('Soft - Keep all changes, but reset head'), value: GG.GitResetMode.Soft },
						{ name: localize('Mixed - Keep working tree, but reset index'), value: GG.GitResetMode.Mixed },
						{ name: localize('Hard - Discard all changes'), value: GG.GitResetMode.Hard }
					], localize('Yes, reset'), (mode) => {
						runAction({ command: 'resetToCommit', repo: this.currentRepo, commit: hash, resetMode: <GG.GitResetMode>mode }, localize('Resetting to Commit'));
					}, target);
				}
			}
		], [
			{
				title: localize('Copy Commit Hash to Clipboard'),
				visible: visibility.copyHash,
				onClick: () => {
					sendMessage({ command: 'copyToClipboard', type: 'Commit Hash', data: hash });
				}
			},
			{
				title: localize('Copy Commit Subject to Clipboard'),
				visible: visibility.copySubject,
				onClick: () => {
					sendMessage({ command: 'copyToClipboard', type: 'Commit Subject', data: commit.message });
				}
			}
		]];
	}

	private getRemoteBranchContextMenuActions(remote: string, target: DialogTarget & RefTarget): ContextMenuActions {
		const refName = target.ref, visibility = this.config.contextMenuActionsVisibility.remoteBranch;
		const branchName = remote !== '' ? refName.substring(remote.length + 1) : '';
		const prefixedRefName = 'remotes/' + refName;
		const isSelectedInBranchesDropdown = this.branchDropdown.isSelected(prefixedRefName);
		return [[
			{
				title: localize('Checkout Branch') + ELLIPSIS,
				visible: visibility.checkout,
				onClick: () => this.checkoutBranchAction(refName, remote, null, target)
			}, {
				title: localize('Create Branch') + ELLIPSIS,
				visible: visibility.createBranch,
				onClick: () => this.createBranchAction(target.hash, branchName, true, target)
			}, {
				title: localize('Delete Remote Branch') + ELLIPSIS,
				visible: visibility.delete && remote !== '',
				onClick: () => {
					dialog.showConfirmation(`${localize('Are you sure you want to delete the remote branch')} <b><i>` + escapeHtml(refName) + '</i></b>?', localize('Yes, delete'), () => {
						runAction({ command: 'deleteRemoteBranch', repo: this.currentRepo, branchName: branchName, remote: remote }, localize('Deleting Remote Branch'));
					}, target);
				}
			}, {
				title: localize('Fetch into local branch') + ELLIPSIS,
				visible: visibility.fetch && remote !== '' && this.gitBranches.includes(branchName) && this.gitBranchHead !== branchName,
				onClick: () => {
					dialog.showForm(`${localize('Are you sure you want to fetch the remote branch')} <b><i>` + escapeHtml(refName) + `</i></b> ${localize('into the local branch')} <b><i>` + escapeHtml(branchName) + '</i></b>?', [{
						type: DialogInputType.Checkbox,
						name: localize('Force Fetch'),
						value: this.config.dialogDefaults.fetchIntoLocalBranch.forceFetch,
						info: localize('Force the local branch to be reset to this remote branch.')
					}], localize('Yes, fetch'), (values) => {
						runAction({ command: 'fetchIntoLocalBranch', repo: this.currentRepo, remote: remote, remoteBranch: branchName, localBranch: branchName, force: <boolean>values[0] }, localize('Fetching Branch'));
					}, target);
				}
			}, {
				title: localize('Merge into current branch') + ELLIPSIS,
				visible: visibility.merge,
				onClick: () => this.mergeAction(refName, refName, GG.MergeActionOn.RemoteTrackingBranch, target)
			}, {
				title: localize('Pull into current branch') + ELLIPSIS,
				visible: visibility.pull && remote !== '',
				onClick: () => {
					dialog.showForm(`${localize('Are you sure you want to pull the remote branch')} <b><i>` + escapeHtml(refName) + `</i></b> ${localize('into')} ` + (this.gitBranchHead !== null ? '<b><i>' + escapeHtml(this.gitBranchHead) + `</i></b> ${localize('(the current branch)')}` : localize('the current branch')) + localize('? If a merge is required:'), [
						{ type: DialogInputType.Checkbox, name: localize('Create a new commit even if fast-forward is possible'), value: this.config.dialogDefaults.pullBranch.noFastForward },
						{ type: DialogInputType.Checkbox, name: localize('Squash Commits'), value: this.config.dialogDefaults.pullBranch.squash, info: localize('Create a single commit on the current branch whose effect is the same as merging this remote branch.') },
						{ type: DialogInputType.Checkbox, name: localize('No Verify'), value: false, info: localize('Skip Git hooks when creating the squash commit. Only applies when "Squash Commits" is enabled.') }
					], localize('Yes, pull'), (values) => {
						runAction({ command: 'pullBranch', repo: this.currentRepo, branchName: branchName, remote: remote, createNewCommit: <boolean>values[0], squash: <boolean>values[1], noVerify: <boolean>values[2] }, localize('Pulling Branch'));
					}, target);
				}
			}
		], [
			this.getViewIssueAction(refName, visibility.viewIssue, target),
			{
				title: localize('Create Pull Request'),
				visible: visibility.createPullRequest && this.gitRepos[this.currentRepo].pullRequestConfig !== null && branchName !== 'HEAD' &&
					(this.gitRepos[this.currentRepo].pullRequestConfig!.sourceRemote === remote || this.gitRepos[this.currentRepo].pullRequestConfig!.destRemote === remote),
				onClick: () => {
					const config = this.gitRepos[this.currentRepo].pullRequestConfig;
					if (config === null) return;
					const isDestRemote = config.destRemote === remote;
					runAction({
						command: 'createPullRequest',
						repo: this.currentRepo,
						config: config,
						sourceRemote: isDestRemote ? config.destRemote! : config.sourceRemote,
						sourceOwner: isDestRemote ? config.destOwner : config.sourceOwner,
						sourceRepo: isDestRemote ? config.destRepo : config.sourceRepo,
						sourceBranch: branchName,
						push: false
					}, localize('Creating Pull Request'));
				}
			}
		], [
			{
				title: localize('Create Archive'),
				visible: visibility.createArchive,
				onClick: () => {
					runAction({ command: 'createArchive', repo: this.currentRepo, ref: refName }, localize('Creating Archive'));
				}
			},
			{
				title: localize('Select in Branches Dropdown'),
				visible: visibility.selectInBranchesDropdown && (!isSelectedInBranchesDropdown || this.branchDropdown.isShowAllSelected()),
				onClick: (e) => this.branchDropdown.selectOption(prefixedRefName, e)
			},
			{
				title: localize('Unselect in Branches Dropdown'),
				visible: visibility.unselectInBranchesDropdown && isSelectedInBranchesDropdown,
				onClick: () => this.branchDropdown.unselectOption(prefixedRefName)
			}
		], [
			{
				title: localize('Copy Branch Name to Clipboard'),
				visible: visibility.copyName,
				onClick: () => {
					sendMessage({ command: 'copyToClipboard', type: 'Branch Name', data: refName });
				}
			}
		]];
	}

	private getStashContextMenuActions(target: DialogTarget & RefTarget): ContextMenuActions {
		const hash = target.hash, selector = target.ref, visibility = this.config.contextMenuActionsVisibility.stash;
		return [[
			{
				title: localize('Apply Stash') + ELLIPSIS,
				visible: visibility.apply,
				onClick: () => {
					dialog.showForm(`${localize('Are you sure you want to apply the stash')} <b><i>` + escapeHtml(selector.substring(5)) + '</i></b>?', [{
						type: DialogInputType.Checkbox,
						name: localize('Reinstate Index'),
						value: this.config.dialogDefaults.applyStash.reinstateIndex,
						info: localize('Attempt to reinstate the indexed changes, in addition to the working tree\'s changes.')
					}], localize('Yes, apply stash'), (values) => {
						runAction({ command: 'applyStash', repo: this.currentRepo, selector: selector, reinstateIndex: <boolean>values[0] }, localize('Applying Stash'));
					}, target);
				}
			}, {
				title: localize('Create Branch from Stash') + ELLIPSIS,
				visible: visibility.createBranch,
				onClick: () => {
					dialog.showRefInput(`${localize('Create a branch from stash')} <b><i>` + escapeHtml(selector.substring(5)) + `</i></b> ${localize('with the name:')}`, '', localize('Create Branch'), (branchName) => {
						runAction({ command: 'branchFromStash', repo: this.currentRepo, selector: selector, branchName: branchName }, localize('Creating Branch'));
					}, target);
				}
			}, {
				title: localize('Pop Stash') + ELLIPSIS,
				visible: visibility.pop,
				onClick: () => {
					dialog.showForm(`${localize('Are you sure you want to pop the stash')} <b><i>` + escapeHtml(selector.substring(5)) + '</i></b>?', [{
						type: DialogInputType.Checkbox,
						name: localize('Reinstate Index'),
						value: this.config.dialogDefaults.popStash.reinstateIndex,
						info: localize('Attempt to reinstate the indexed changes, in addition to the working tree\'s changes.')
					}], localize('Yes, pop stash'), (values) => {
						runAction({ command: 'popStash', repo: this.currentRepo, selector: selector, reinstateIndex: <boolean>values[0] }, localize('Popping Stash'));
					}, target);
				}
			}, {
				title: localize('Drop Stash') + ELLIPSIS,
				visible: visibility.drop,
				onClick: () => {
					dialog.showConfirmation(`${localize('Are you sure you want to drop the stash')} <b><i>` + escapeHtml(selector.substring(5)) + '</i></b>?', localizeDropStashConfirmation(), () => {
						runAction({ command: 'dropStash', repo: this.currentRepo, selector: selector }, localize('Dropping Stash'));
					}, target);
				}
			}
		], [
			{
				title: localize('Copy Stash Name to Clipboard'),
				visible: visibility.copyName,
				onClick: () => {
					sendMessage({ command: 'copyToClipboard', type: 'Stash Name', data: selector });
				}
			}, {
				title: localize('Copy Stash Hash to Clipboard'),
				visible: visibility.copyHash,
				onClick: () => {
					sendMessage({ command: 'copyToClipboard', type: 'Stash Hash', data: hash });
				}
			}
		]];
	}

	private getTagContextMenuActions(isAnnotated: boolean, target: DialogTarget & RefTarget): ContextMenuActions {
		const hash = target.hash, tagName = target.ref, visibility = this.config.contextMenuActionsVisibility.tag;
		return [[
			{
				title: localize('View Details'),
				visible: visibility.viewDetails && isAnnotated,
				onClick: () => {
					runAction({ command: 'tagDetails', repo: this.currentRepo, tagName: tagName, commitHash: hash }, localize('Retrieving Tag Details'));
				}
			}, {
				title: localize('Delete Tag') + ELLIPSIS,
				visible: visibility.delete,
				onClick: () => {
					let message = `${localize('Are you sure you want to delete the tag')} <b><i>` + escapeHtml(tagName) + '</i></b>?';
					if (this.gitRemotes.length > 1) {
						let options = [{ name: localize('Don\'t delete on any remote'), value: '-1' }];
						this.gitRemotes.forEach((remote, i) => options.push({ name: remote, value: i.toString() }));
						dialog.showSelect(message + `<br>${localize('Do you also want to delete the tag on a remote:')}`, '-1', options, localize('Yes, delete'), remoteIndex => {
							this.deleteTagAction(tagName, remoteIndex !== '-1' ? this.gitRemotes[parseInt(remoteIndex)] : null);
						}, target);
					} else if (this.gitRemotes.length === 1) {
						dialog.showCheckbox(message, localize('Also delete on remote'), false, localize('Yes, delete'), deleteOnRemote => {
							this.deleteTagAction(tagName, deleteOnRemote ? this.gitRemotes[0] : null);
						}, target);
					} else {
						dialog.showConfirmation(message, localize('Yes, delete'), () => {
							this.deleteTagAction(tagName, null);
						}, target);
					}
				}
			}, {
				title: localize('Push Tag') + ELLIPSIS,
				visible: visibility.push && this.gitRemotes.length > 0,
				onClick: () => {
					const runPushTagAction = (remotes: string[]) => {
						runAction({
							command: 'pushTag',
							repo: this.currentRepo,
							tagName: tagName,
							remotes: remotes,
							commitHash: hash,
							skipRemoteCheck: globalState.pushTagSkipRemoteCheck
						}, localize('Pushing Tag'));
					};

					if (this.gitRemotes.length === 1) {
						dialog.showConfirmation(`${localize('Are you sure you want to push the tag')} <b><i>` + escapeHtml(tagName) + `</i></b> ${localize('to the remote')} <b><i>` + escapeHtml(this.gitRemotes[0]) + '</i></b>?', localize('Yes, push'), () => {
							runPushTagAction([this.gitRemotes[0]]);
						}, target);
					} else if (this.gitRemotes.length > 1) {
						const defaults = [this.getPushRemote()];
						const options = this.gitRemotes.map((remote) => ({ name: remote, value: remote }));
						dialog.showMultiSelect(`${localize('Are you sure you want to push the tag')} <b><i>` + escapeHtml(tagName) + `</i></b>${localize('? Select the remote(s) to push the tag to:')}`, defaults, options, localize('Yes, push'), (remotes) => {
							runPushTagAction(remotes);
						}, target);
					}
				}
			}
		], [
			{
				title: localize('Create Archive'),
				visible: visibility.createArchive,
				onClick: () => {
					runAction({ command: 'createArchive', repo: this.currentRepo, ref: tagName }, localize('Creating Archive'));
				}
			},
			{
				title: localize('Copy Tag Name to Clipboard'),
				visible: visibility.copyName,
				onClick: () => {
					sendMessage({ command: 'copyToClipboard', type: 'Tag Name', data: tagName });
				}
			}
		]];
	}

	private getUncommittedChangesContextMenuActions(target: DialogTarget & CommitTarget): ContextMenuActions {
		let visibility = this.config.contextMenuActionsVisibility.uncommittedChanges;
		return [[
			{
				title: localize('Stash uncommitted changes') + ELLIPSIS,
				visible: visibility.stash,
				onClick: () => {
					dialog.showForm(`${localize('Are you sure you want to stash the')} <b>${localize('uncommitted changes')}</b>?`, [
						{ type: DialogInputType.Text, name: localize('Message'), default: '', placeholder: localize('Optional') },
						{ type: DialogInputType.Checkbox, name: localize('Include Untracked'), value: this.config.dialogDefaults.stashUncommittedChanges.includeUntracked, info: localize('Include all untracked files in the stash, and then clean them from the working directory.') }
					], localize('Yes, stash'), (values) => {
						runAction({ command: 'pushStash', repo: this.currentRepo, message: <string>values[0], includeUntracked: <boolean>values[1] }, localize('Stashing uncommitted changes'));
					}, target);
				}
			}
		], [
			{
				title: localize('Reset uncommitted changes') + ELLIPSIS,
				visible: visibility.reset,
				onClick: () => {
					dialog.showSelect(`${localize('Are you sure you want to reset the')} <b>${localize('uncommitted changes')}</b> ${localize('to')} <b>HEAD</b>?`, this.config.dialogDefaults.resetUncommitted.mode, [
						{ name: localize('Mixed - Keep working tree, but reset index'), value: GG.GitResetMode.Mixed },
						{ name: localize('Hard - Discard all changes'), value: GG.GitResetMode.Hard }
					], localize('Yes, reset'), (mode) => {
						runAction({ command: 'resetToCommit', repo: this.currentRepo, commit: 'HEAD', resetMode: <GG.GitResetMode>mode }, localize('Resetting uncommitted changes'));
					}, target);
				}
			}, {
				title: localize('Clean untracked files') + ELLIPSIS,
				visible: visibility.clean,
				onClick: () => {
					dialog.showCheckbox(localize('Are you sure you want to clean all untracked files?'), localize('Clean untracked directories'), true, localize('Yes, clean'), directories => {
						runAction({ command: 'cleanUntrackedFiles', repo: this.currentRepo, directories: directories }, localize('Cleaning untracked files'));
					}, target);
				}
			}
		], [
			{
				title: localize('Open Source Control View'),
				visible: visibility.openSourceControlView,
				onClick: () => {
					sendMessage({ command: 'viewScm' });
				}
			}
		]];
	}

	private getViewIssueAction(refName: string, visible: boolean, target: DialogTarget & RefTarget): ContextMenuAction {
		const issueLinks: { url: string, displayText: string }[] = [];

		let issueLinking: IssueLinking | null, match: RegExpExecArray | null;
		if (visible && (issueLinking = parseIssueLinkingConfig(this.gitRepos[this.currentRepo].issueLinkingConfig)) !== null) {
			issueLinking.regexp.lastIndex = 0;
			while (match = issueLinking.regexp.exec(refName)) {
				if (match[0].length === 0) break;
				issueLinks.push({
					url: generateIssueLinkFromMatch(match, issueLinking),
					displayText: match[0]
				});
			}
		}

		return {
			title: localize('View Issue') + (issueLinks.length > 1 ? ELLIPSIS : ''),
			visible: issueLinks.length > 0,
			onClick: () => {
				if (issueLinks.length > 1) {
					dialog.showSelect(localize('Select which issue you want to view for this branch:'), '0', issueLinks.map((issueLink, i) => ({ name: issueLink.displayText, value: i.toString() })), localize('View Issue'), (value) => {
						sendMessage({ command: 'openExternalUrl', url: issueLinks[parseInt(value)].url });
					}, target);
				} else if (issueLinks.length === 1) {
					sendMessage({ command: 'openExternalUrl', url: issueLinks[0].url });
				}
			}
		};
	}


	/* Actions */

	private addTagAction(hash: string, initialName: string, initialType: GG.TagType, initialMessage: string, initialPushToRemote: string | null, target: DialogTarget & CommitTarget, isInitialLoad: boolean = true) {
		let mostRecentTagsIndex = -1;
		for (let i = 0; i < this.commits.length; i++) {
			if (this.commits[i].tags.length > 0 && (mostRecentTagsIndex === -1 || this.commits[i].date > this.commits[mostRecentTagsIndex].date)) {
				mostRecentTagsIndex = i;
			}
		}
		const mostRecentTags = mostRecentTagsIndex > -1 ? this.commits[mostRecentTagsIndex].tags.map((tag) => '"' + tag.name + '"') : [];

		const inputs: DialogInput[] = [
			{ type: DialogInputType.TextRef, name: localize('Name'), default: initialName, info: mostRecentTags.length > 0 ? localizePlural(mostRecentTags.length, 'The most recent tag in the loaded commits is {0}.', 'The most recent tags in the loaded commits are {0}.', formatCommaSeparatedList(mostRecentTags)) : undefined },
			{ type: DialogInputType.Select, name: localize('Type'), default: initialType === GG.TagType.Annotated ? 'annotated' : 'lightweight', options: [{ name: localize('Annotated'), value: 'annotated' }, { name: localize('Lightweight'), value: 'lightweight' }] },
			{ type: DialogInputType.Text, name: localize('Message'), default: initialMessage, placeholder: localize('Optional'), info: localize('A message can only be added to an annotated tag.') }
		];
		if (this.gitRemotes.length > 1) {
			const options = [{ name: localize('Don\'t push'), value: '-1' }];
			this.gitRemotes.forEach((remote, i) => options.push({ name: remote, value: i.toString() }));
			const defaultOption = initialPushToRemote !== null
				? this.gitRemotes.indexOf(initialPushToRemote)
				: isInitialLoad && this.config.dialogDefaults.addTag.pushToRemote
					? this.gitRemotes.indexOf(this.getPushRemote())
					: -1;
			inputs.push({ type: DialogInputType.Select, name: localize('Push to remote'), options: options, default: defaultOption.toString(), info: localize('Once this tag has been added, push it to this remote.') });
		} else if (this.gitRemotes.length === 1) {
			const defaultValue = initialPushToRemote !== null || (isInitialLoad && this.config.dialogDefaults.addTag.pushToRemote);
			inputs.push({ type: DialogInputType.Checkbox, name: localize('Push to remote'), value: defaultValue, info: localize('Once this tag has been added, push it to the repositories remote.') });
		}

		dialog.showForm(`${localize('Add tag to commit')} <b><i>` + abbrevCommit(hash) + '</i></b>:', inputs, localize('Add Tag'), (values) => {
			const tagName = <string>values[0];
			const type = <string>values[1] === 'annotated' ? GG.TagType.Annotated : GG.TagType.Lightweight;
			const message = <string>values[2];
			const pushToRemote = this.gitRemotes.length > 1 && <string>values[3] !== '-1'
				? this.gitRemotes[parseInt(<string>values[3])]
				: this.gitRemotes.length === 1 && <boolean>values[3]
					? this.gitRemotes[0]
					: null;

			const runAddTagAction = (force: boolean) => {
				runAction({
					command: 'addTag',
					repo: this.currentRepo,
					tagName: tagName,
					commitHash: hash,
					type: type,
					message: message,
					pushToRemote: pushToRemote,
					pushSkipRemoteCheck: globalState.pushTagSkipRemoteCheck,
					force: force
				}, localize('Adding Tag'));
			};

			if (this.gitTags.includes(tagName)) {
				dialog.showTwoButtons(`${localize('A tag named')} <b><i>` + escapeHtml(tagName) + `</i></b> ${localize('already exists, do you want to replace it with this new tag?')}`, localize('Yes, replace the existing tag'), () => {
					runAddTagAction(true);
				}, localize('No, choose another tag name'), () => {
					this.addTagAction(hash, tagName, type, message, pushToRemote, target, false);
				}, target);
			} else {
				runAddTagAction(false);
			}
		}, target);
	}

	private checkoutBranchAction(refName: string, remote: string | null, prefillName: string | null, target: DialogTarget & (CommitTarget | RefTarget)) {
		if (remote !== null) {
			dialog.showRefInput(`${localize('Enter the name of the new branch you would like to create when checking out')} <b><i>` + escapeHtml(refName) + '</i></b>:', (prefillName !== null ? prefillName : (remote !== '' ? refName.substring(remote.length + 1) : refName)), localize('Checkout Branch'), newBranch => {
				if (this.gitBranches.includes(newBranch)) {
					const canPullFromRemote = remote !== '';
					dialog.showTwoButtons(`${localize('The name')} <b><i>` + escapeHtml(newBranch) + `</i></b> ${localize('is already used by another branch:')}`, localize('Choose another branch name'), () => {
						this.checkoutBranchAction(refName, remote, newBranch, target);
					}, localize('Checkout the existing branch') + (canPullFromRemote ? ` ${localize('& pull changes')}` : ''), () => {
						runAction({
							command: 'checkoutBranch',
							repo: this.currentRepo,
							branchName: newBranch,
							remoteBranch: null,
							pullAfterwards: canPullFromRemote
								? {
									branchName: refName.substring(remote.length + 1),
									remote: remote,
									createNewCommit: this.config.dialogDefaults.pullBranch.noFastForward,
									squash: this.config.dialogDefaults.pullBranch.squash,
									noVerify: false
								}
								: null
						}, localize('Checking out Branch') + (canPullFromRemote ? ` ${localize('& Pulling Changes')}` : ''));
					}, target);
				} else {
					runAction({ command: 'checkoutBranch', repo: this.currentRepo, branchName: newBranch, remoteBranch: refName, pullAfterwards: null }, localize('Checking out Branch'));
				}
			}, target);
		} else {
			runAction({ command: 'checkoutBranch', repo: this.currentRepo, branchName: refName, remoteBranch: null, pullAfterwards: null }, localize('Checking out Branch'));
		}
	}

	private createBranchAction(hash: string, initialName: string, initialCheckOut: boolean, target: DialogTarget & CommitTarget) {
		dialog.showForm(`${localize('Create branch at commit')} <b><i>` + abbrevCommit(hash) + '</i></b>:', [
			{ type: DialogInputType.TextRef, name: localize('Name'), default: initialName },
			{ type: DialogInputType.Checkbox, name: localize('Check out'), value: initialCheckOut }
		], localize('Create Branch'), (values) => {
			const branchName = <string>values[0], checkOut = <boolean>values[1];
			if (this.gitBranches.includes(branchName)) {
				dialog.showTwoButtons(`${localize('A branch named')} <b><i>` + escapeHtml(branchName) + `</i></b> ${localize('already exists, do you want to replace it with this new branch?')}`, localize('Yes, replace the existing branch'), () => {
					runAction({ command: 'createBranch', repo: this.currentRepo, branchName: branchName, commitHash: hash, checkout: checkOut, force: true }, localize('Creating Branch'));
				}, localize('No, choose another branch name'), () => {
					this.createBranchAction(hash, branchName, checkOut, target);
				}, target);
			} else {
				runAction({ command: 'createBranch', repo: this.currentRepo, branchName: branchName, commitHash: hash, checkout: checkOut, force: false }, localize('Creating Branch'));
			}
		}, target);
	}

	private deleteTagAction(refName: string, deleteOnRemote: string | null) {
		runAction({ command: 'deleteTag', repo: this.currentRepo, tagName: refName, deleteOnRemote: deleteOnRemote }, localize('Deleting Tag'));
	}

	private fetchFromRemotesAction() {
		runAction({ command: 'fetch', repo: this.currentRepo, name: null, prune: this.config.fetchAndPrune, pruneTags: this.config.fetchAndPruneTags }, localize('Fetching from Remote(s)'));
	}

	private mergeAction(obj: string, name: string, actionOn: GG.MergeActionOn, target: DialogTarget & (CommitTarget | RefTarget)) {
		dialog.showForm(`${localize('Are you sure you want to merge')} ` + localize(actionOn).toLowerCase() + ' <b><i>' + escapeHtml(name) + `</i></b> ${localize('into')} ` + (this.gitBranchHead !== null ? '<b><i>' + escapeHtml(this.gitBranchHead) + `</i></b> ${localize('(the current branch)')}` : localize('the current branch')) + '?', [
			{ type: DialogInputType.Checkbox, name: localize('Create a new commit even if fast-forward is possible'), value: this.config.dialogDefaults.merge.noFastForward },
			{ type: DialogInputType.Checkbox, name: localize('Allow unrelated histories'), value: this.config.dialogDefaults.merge.allowUnrelatedHistories, info: localize('Allow merging branches from two completely different repositories or branches.') },
			{ type: DialogInputType.Checkbox, name: localize('Squash Commits'), value: this.config.dialogDefaults.merge.squash, info: `${localize('Create a single commit on the current branch whose effect is the same as merging this')} ` + localize(actionOn).toLowerCase() + '.' },
			{ type: DialogInputType.Checkbox, name: localize('No Verify'), value: false, info: localize('Skip Git hooks when creating the squash commit. Only applies when "Squash Commits" is enabled.') },
			{ type: DialogInputType.Checkbox, name: localize('No Commit'), value: this.config.dialogDefaults.merge.noCommit, info: localize('The changes of the merge will be staged but not committed, so that you can review and/or modify the merge result before committing.') }
		], localize('Yes, merge'), (values) => {
			runAction({ command: 'merge', repo: this.currentRepo, obj: obj, actionOn: actionOn, createNewCommit: <boolean>values[0], allowUnrelatedHistories: <boolean>values[1], squash: <boolean>values[2], noVerify: <boolean>values[3], noCommit: <boolean>values[4] }, `${localize('Merging')} ` + localize(actionOn));
		}, target);
	}

	private rebaseAction(obj: string, name: string, actionOn: GG.RebaseActionOn, target: DialogTarget & (CommitTarget | RefTarget)) {
		dialog.showForm(`${localize('Are you sure you want to rebase')} ` + (this.gitBranchHead !== null ? '<b><i>' + escapeHtml(this.gitBranchHead) + `</i></b> ${localize('(the current branch)')}` : localize('the current branch')) + ` ${localize('on')} ` + localize(actionOn).toLowerCase() + ' <b><i>' + escapeHtml(name) + '</i></b>?', [
			{
				type: DialogInputType.Radio, name: localize('Rebase Mode'), options: [
					{ name: localize('Rebase'), value: 'standard' },
					{ name: localize('Interactive Rebase (Todo Editor)'), value: 'interactive-extension' },
					{ name: localize('Interactive Rebase (New Terminal)'), value: 'interactive-terminal' }
				], default: this.config.dialogDefaults.rebase.interactive ? 'interactive-extension' : 'standard'
			},
			{ type: DialogInputType.Checkbox, name: localize('Ignore Date'), value: this.config.dialogDefaults.rebase.ignoreDate, info: localize('Only applicable to a non-interactive rebase.') },
			{ type: DialogInputType.Checkbox, name: 'Signed-off-by', value: false, info: localize('Add Signed-off-by trailer to rebased commits (--signoff).') }
		], localize('Yes, rebase'), (values) => {
			const mode = <string>values[0];
			const signoff = <boolean>values[2];
			if (mode === 'interactive-extension') {
				this.pendingRebaseTodo = { repo: this.currentRepo, obj: obj, actionOn: actionOn, signoff: signoff };
				dialog.showActionRunning(localize('Loading Rebase Todo List'));
				sendMessage({ command: 'getRebaseTodoList', repo: this.currentRepo, obj: obj, actionOn: actionOn });
			} else {
				const interactive = mode === 'interactive-terminal';
				runAction({ command: 'rebase', repo: this.currentRepo, obj: obj, actionOn: actionOn, ignoreDate: <boolean>values[1], interactive: interactive, signoff: signoff }, interactive ? localize('Launching Interactive Rebase') : `${localize('Rebasing on')} ` + localize(actionOn));
			}
		}, target);
	}

	public showRebaseTodoEditor(items: ReadonlyArray<GG.RebaseTodoItem>) {
		if (this.pendingRebaseTodo === null) return;
		const ctx = this.pendingRebaseTodo;

		if (items.length === 0) {
			dialog.showError(localize('Nothing to rebase'), localize('There are no commits in the rebase range.'), null, null);
			this.pendingRebaseTodo = null;
			return;
		}

		let html = `<b>${localize('Interactive Rebase Todo')}</b><br><br>`;
		html += '<table class="rebaseTodoEditor"><tbody>';
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			html += '<tr data-index="' + i + '" data-hash="' + escapeHtml(item.hash) + '" data-action="pick">'
				+ `<td class="dragHandle" title="${localize('Drag to reorder')}">&#x2630;</td>`
				+ '<td class="todoHash">' + escapeHtml(item.hash) + '</td>'
				+ '<td class="todoAction"><select>'
				+ '<option value="pick" selected>pick</option>'
				+ '<option value="reword">reword</option>'
				+ '<option value="edit">edit</option>'
				+ '<option value="squash">squash</option>'
				+ '<option value="fixup">fixup</option>'
				+ '<option value="drop">drop</option>'
				+ '</select></td>'
				+ '<td class="todoSubject">' + escapeHtml(item.subject) + '</td>'
				+ '</tr>';
		}
		html += '</tbody></table>';

		const cleanup = () => {
			this.pendingRebaseTodo = null;
			if (this.todoDialogDragAbort) {
				this.todoDialogDragAbort.abort();
				this.todoDialogDragAbort = null;
			}
		};

		dialog.showCustom(html, localize('Rebase'), () => {
			const actionBtn = document.getElementById('dialogAction');
			if (actionBtn && actionBtn.classList.contains('disabled')) return;
			const rows = document.querySelectorAll('.rebaseTodoEditor tbody tr');
			const entries: GG.RebaseTodoEntry[] = [];
			rows.forEach((row) => {
				const hash = (<HTMLElement>row).dataset.hash!;
				const action = (<HTMLSelectElement>row.querySelector('.todoAction select')!).value as GG.RebaseTodoAction;
				entries.push({ hash: hash, action: action });
			});
			sendMessage({ command: 'rebaseInteractive', repo: ctx.repo, obj: ctx.obj, actionOn: ctx.actionOn, entries: entries, signoff: ctx.signoff });
			dialog.close();
			cleanup();
		}, localize('Cancel'), () => {
			dialog.close();
		}, cleanup);

		this.setupTodoDragAndDrop();
		this.setupTodoActionStyling();
		this.setupTodoDialogDrag();
	}

	private setupTodoDragAndDrop() {
		const tbody = document.querySelector('.rebaseTodoEditor tbody');
		if (tbody === null) return;
		let dragRow: HTMLElement | null = null;

		const handles = tbody.querySelectorAll('.dragHandle');
		handles.forEach((handle) => {
			handle.addEventListener('mousedown', (e: Event) => {
				const evt = e as MouseEvent;
				dragRow = (handle as HTMLElement).closest('tr');
				if (!dragRow) return;
				dragRow.classList.add('dragging');
				evt.preventDefault();
				let lastInsertRef: Node | null = dragRow.nextSibling;

				const onMouseMove = (me: MouseEvent) => {
					if (!dragRow) return;
					const rows = Array.from(tbody.querySelectorAll('tr')) as HTMLElement[];
					let newRef: Node | null = null;
					for (let i = 0; i < rows.length; i++) {
						if (rows[i] === dragRow) continue;
						const rect = rows[i].getBoundingClientRect();
						if (me.clientY < rect.top + rect.height / 2) {
							newRef = rows[i];
							break;
						}
					}
					if (newRef === lastInsertRef) return;
					if (newRef) {
						tbody.insertBefore(dragRow, newRef);
					} else {
						tbody.appendChild(dragRow);
					}
					lastInsertRef = newRef;
					this.updateTodoGrouping();
				};

				const onMouseUp = () => {
					document.removeEventListener('mousemove', onMouseMove);
					document.removeEventListener('mouseup', onMouseUp);
					if (dragRow) {
						dragRow.classList.remove('dragging');
						dragRow = null;
					}
					this.updateTodoGrouping();
				};

				document.addEventListener('mousemove', onMouseMove);
				document.addEventListener('mouseup', onMouseUp);
			});
		});
	}

	private setupTodoActionStyling() {
		const selects = document.querySelectorAll('.rebaseTodoEditor .todoAction select');
		selects.forEach((select) => {
			select.addEventListener('change', () => {
				const row = (select as HTMLElement).closest('tr');
				if (row) {
					(<HTMLElement>row).dataset.action = (<HTMLSelectElement>select).value;
				}
				this.updateTodoGrouping();
			});
		});
	}

	private updateTodoGrouping() {
		const rows = document.querySelectorAll('.rebaseTodoEditor tbody tr');
		let hasError = false;
		rows.forEach((row) => {
			row.classList.remove('groupStart', 'groupMember', 'groupLast', 'todoError');
		});
		for (let i = 0; i < rows.length; i++) {
			const action = (<HTMLElement>rows[i]).dataset.action;
			if (action === 'squash' || action === 'fixup') {
				// Check if there's a non-squash/fixup row above
				let hasParent = false;
				for (let j = i - 1; j >= 0; j--) {
					const prevAction = (<HTMLElement>rows[j]).dataset.action;
					if (prevAction !== 'squash' && prevAction !== 'fixup') {
						hasParent = true;
						rows[j].classList.add('groupStart');
						break;
					}
				}
				if (!hasParent) {
					rows[i].classList.add('todoError');
					hasError = true;
				} else {
					rows[i].classList.add('groupMember');
				}
				const nextAction = i + 1 < rows.length ? (<HTMLElement>rows[i + 1]).dataset.action : null;
				if (nextAction !== 'squash' && nextAction !== 'fixup') {
					rows[i].classList.add('groupLast');
				}
			}
		}
		const actionBtn = document.getElementById('dialogAction');
		if (actionBtn) {
			if (hasError) {
				actionBtn.classList.add('disabled');
				actionBtn.title = localize('squash/fixup cannot be the first action — needs a preceding pick/reword/edit');
			} else {
				actionBtn.classList.remove('disabled');
				actionBtn.title = '';
			}
		}
	}

	private setupTodoDialogDrag() {
		const dialogElem = document.querySelector('.dialog:has(.rebaseTodoEditor)') as HTMLElement;
		if (dialogElem === null) return;
		let isDragging = false, offsetX = 0, offsetY = 0;
		const ac = new AbortController();

		const titleElem = dialogElem.querySelector('.dialogContent > b');
		if (titleElem === null) return;
		titleElem.addEventListener('mousedown', (e: Event) => {
			const me = e as MouseEvent;
			isDragging = true;
			const rect = dialogElem.getBoundingClientRect();
			offsetX = me.clientX - rect.left;
			offsetY = me.clientY - rect.top;
			dialogElem.style.transform = 'none';
			dialogElem.style.left = rect.left + 'px';
			dialogElem.style.top = rect.top + 'px';
			me.preventDefault();
		}, { signal: ac.signal });

		document.addEventListener('mousemove', (e: MouseEvent) => {
			if (!isDragging) return;
			dialogElem.style.left = (e.clientX - offsetX) + 'px';
			dialogElem.style.top = (e.clientY - offsetY) + 'px';
		}, { signal: ac.signal });

		document.addEventListener('mouseup', () => {
			isDragging = false;
		}, { signal: ac.signal });

		this.todoDialogDragAbort = ac;
	}
	private todoDialogDragAbort: AbortController | null = null;


	/* Table Utils */

	private makeTableResizable() {
		let colHeadersElem = document.getElementById('tableColHeaders')!, cols = <HTMLCollectionOf<HTMLElement>>document.getElementsByClassName('tableColHeader');
		let columnWidths: GG.ColumnWidth[], mouseX = -1, col = -1, colIndex = -1;

		const makeTableFixedLayout = () => {
			cols[0].style.width = columnWidths[0] + 'px';
			cols[0].style.padding = '';
			for (let i = 2; i < cols.length; i++) {
				cols[i].style.width = columnWidths[parseInt(cols[i].dataset.col!)] + 'px';
			}
			this.tableElem.className = 'fixedLayout';
			this.tableElem.style.removeProperty(CSS_PROP_LIMIT_GRAPH_WIDTH);
			this.graph.limitMaxWidth(columnWidths[0] + COLUMN_LEFT_RIGHT_PADDING);
		};

		for (let i = 0; i < cols.length; i++) {
			let col = parseInt(cols[i].dataset.col!);
			cols[i].innerHTML += (i > 0 ? '<span class="resizeCol left" data-col="' + (col - 1) + '"></span>' : '') + (i < cols.length - 1 ? '<span class="resizeCol right" data-col="' + col + '"></span>' : '');
		}

		let cWidths = this.gitRepos[this.currentRepo].columnWidths;
		if (cWidths === null) { // Initialise auto column layout if it is the first time viewing the repo.
			let defaults = this.config.defaultColumnVisibility;
			columnWidths = [COLUMN_AUTO, COLUMN_AUTO, defaults.date ? COLUMN_AUTO : COLUMN_HIDDEN, defaults.author ? COLUMN_AUTO : COLUMN_HIDDEN, defaults.commit ? COLUMN_AUTO : COLUMN_HIDDEN];
			this.saveColumnWidths(columnWidths);
		} else {
			columnWidths = [cWidths[0], COLUMN_AUTO, cWidths[1], cWidths[2], cWidths[3]];
		}

		if (columnWidths[0] !== COLUMN_AUTO) {
			// Table should have fixed layout
			makeTableFixedLayout();
		} else {
			// Table should have automatic layout
			this.tableElem.className = 'autoLayout';

			let colWidth = cols[0].offsetWidth, graphWidth = this.graph.getContentWidth();
			let maxWidth = Math.round(this.viewElem.clientWidth * 0.333);
			if (Math.max(graphWidth, colWidth) > maxWidth) {
				this.graph.limitMaxWidth(maxWidth);
				graphWidth = maxWidth;
				this.tableElem.className += ' limitGraphWidth';
				this.tableElem.style.setProperty(CSS_PROP_LIMIT_GRAPH_WIDTH, maxWidth + 'px');
			} else {
				this.graph.limitMaxWidth(-1);
				this.tableElem.style.removeProperty(CSS_PROP_LIMIT_GRAPH_WIDTH);
			}

			if (colWidth < Math.max(graphWidth, 64)) {
				cols[0].style.padding = '6px ' + Math.floor((Math.max(graphWidth, 64) - (colWidth - COLUMN_LEFT_RIGHT_PADDING)) / 2) + 'px';
			}
		}

		const processResizingColumn: EventListener = (e) => {
			if (col > -1) {
				let mouseEvent = <MouseEvent>e;
				let mouseDeltaX = mouseEvent.clientX - mouseX;

				if (col === 0) {
					if (columnWidths[0] + mouseDeltaX < COLUMN_MIN_WIDTH) mouseDeltaX = -columnWidths[0] + COLUMN_MIN_WIDTH;
					if (cols[1].clientWidth - COLUMN_LEFT_RIGHT_PADDING - mouseDeltaX < COLUMN_MIN_WIDTH) mouseDeltaX = cols[1].clientWidth - COLUMN_LEFT_RIGHT_PADDING - COLUMN_MIN_WIDTH;
					columnWidths[0] += mouseDeltaX;
					cols[0].style.width = columnWidths[0] + 'px';
					this.graph.limitMaxWidth(columnWidths[0] + COLUMN_LEFT_RIGHT_PADDING);
				} else {
					let colWidth = col !== 1 ? columnWidths[col] : cols[1].clientWidth - COLUMN_LEFT_RIGHT_PADDING;
					let nextCol = col + 1;
					while (columnWidths[nextCol] === COLUMN_HIDDEN) nextCol++;

					if (colWidth + mouseDeltaX < COLUMN_MIN_WIDTH) mouseDeltaX = -colWidth + COLUMN_MIN_WIDTH;
					if (columnWidths[nextCol] - mouseDeltaX < COLUMN_MIN_WIDTH) mouseDeltaX = columnWidths[nextCol] - COLUMN_MIN_WIDTH;
					if (col !== 1) {
						columnWidths[col] += mouseDeltaX;
						cols[colIndex].style.width = columnWidths[col] + 'px';
					}
					columnWidths[nextCol] -= mouseDeltaX;
					cols[colIndex + 1].style.width = columnWidths[nextCol] + 'px';
				}
				mouseX = mouseEvent.clientX;
			}
		};
		const stopResizingColumn: EventListener = () => {
			if (col > -1) {
				col = -1;
				colIndex = -1;
				mouseX = -1;
				eventOverlay.remove();
				this.saveColumnWidths(columnWidths);
			}
		};

		colHeadersElem.closest('table')!.addEventListener('mousedown', e => {
			if (!(e.target instanceof HTMLElement) || !e.target.classList.contains('resizeCol')) return;
			col = parseInt((<HTMLElement>e.target).dataset.col!);
			while (columnWidths[col] === COLUMN_HIDDEN) col--;
			mouseX = (<MouseEvent>e).clientX;

			let isAuto = columnWidths[0] === COLUMN_AUTO;
			for (let i = 0; i < cols.length; i++) {
				let curCol = parseInt(cols[i].dataset.col!);
				if (isAuto && curCol !== 1) columnWidths[curCol] = cols[i].clientWidth - COLUMN_LEFT_RIGHT_PADDING;
				if (curCol === col) colIndex = i;
			}
			if (isAuto) makeTableFixedLayout();
			eventOverlay.create('colResize', processResizingColumn, stopResizingColumn);
		});

		colHeadersElem.addEventListener('contextmenu', (e: MouseEvent) => {
			handledEvent(e);

			const toggleColumnState = (col: number, defaultWidth: number) => {
				columnWidths[col] = columnWidths[col] !== COLUMN_HIDDEN ? COLUMN_HIDDEN : columnWidths[0] === COLUMN_AUTO ? COLUMN_AUTO : defaultWidth - COLUMN_LEFT_RIGHT_PADDING;
				this.saveColumnWidths(columnWidths);
				this.render();
			};

			const commitOrdering = getCommitOrdering(this.gitRepos[this.currentRepo].commitOrdering);
			const changeCommitOrdering = (repoCommitOrdering: GG.RepoCommitOrdering) => {
				this.saveRepoStateValue(this.currentRepo, 'commitOrdering', repoCommitOrdering);
				this.refresh(true);
			};

			contextMenu.show([
				[
					{
						title: localize('Date'),
						visible: true,
						checked: columnWidths[2] !== COLUMN_HIDDEN,
						onClick: () => toggleColumnState(2, 128)
					},
					{
						title: localize('Author'),
						visible: true,
						checked: columnWidths[3] !== COLUMN_HIDDEN,
						onClick: () => toggleColumnState(3, 128)
					},
					{
						title: localize('Commit'),
						visible: true,
						checked: columnWidths[4] !== COLUMN_HIDDEN,
						onClick: () => toggleColumnState(4, 80)
					}
				],
				[
					{
						title: localize('Commit Timestamp Order'),
						visible: true,
						checked: commitOrdering === GG.CommitOrdering.Date,
						onClick: () => changeCommitOrdering(GG.RepoCommitOrdering.Date)
					},
					{
						title: localize('Author Timestamp Order'),
						visible: true,
						checked: commitOrdering === GG.CommitOrdering.AuthorDate,
						onClick: () => changeCommitOrdering(GG.RepoCommitOrdering.AuthorDate)
					},
					{
						title: localize('Topological Order'),
						visible: true,
						checked: commitOrdering === GG.CommitOrdering.Topological,
						onClick: () => changeCommitOrdering(GG.RepoCommitOrdering.Topological)
					}
				]
			], true, null, e, this.viewElem);
		});
	}

	public getColumnVisibility() {
		let colWidths = this.gitRepos[this.currentRepo].columnWidths;
		if (colWidths !== null) {
			return { date: colWidths[1] !== COLUMN_HIDDEN, author: colWidths[2] !== COLUMN_HIDDEN, commit: colWidths[3] !== COLUMN_HIDDEN };
		} else {
			let defaults = this.config.defaultColumnVisibility;
			return { date: defaults.date, author: defaults.author, commit: defaults.commit };
		}
	}

	private getNumColumns() {
		let colVisibility = this.getColumnVisibility();
		return 2 + (colVisibility.date ? 1 : 0) + (colVisibility.author ? 1 : 0) + (colVisibility.commit ? 1 : 0);
	}

	/**
	 * Scroll the view to the previous or next stash.
	 * @param next TRUE => Jump to the next stash, FALSE => Jump to the previous stash.
	 */
	private scrollToStash(next: boolean) {
		const stashCommits = this.commits.filter((commit) => commit.stash !== null);
		if (stashCommits.length > 0) {
			const curTime = (new Date()).getTime();
			if (this.lastScrollToStash.time < curTime - 5000) {
				// Reset the lastScrollToStash hash if it was more than 5 seconds ago
				this.lastScrollToStash.hash = null;
			}

			const lastScrollToStashCommitIndex = this.lastScrollToStash.hash !== null
				? stashCommits.findIndex((commit) => commit.hash === this.lastScrollToStash.hash)
				: -1;
			let scrollToStashCommitIndex = lastScrollToStashCommitIndex + (next ? 1 : -1);
			if (scrollToStashCommitIndex >= stashCommits.length) {
				scrollToStashCommitIndex = 0;
			} else if (scrollToStashCommitIndex < 0) {
				scrollToStashCommitIndex = stashCommits.length - 1;
			}
			this.scrollToCommit(stashCommits[scrollToStashCommitIndex].hash, true, true);
			this.lastScrollToStash.time = curTime;
			this.lastScrollToStash.hash = stashCommits[scrollToStashCommitIndex].hash;
		}
	}

	/**
	 * Scroll the view to a commit (if it exists).
	 * @param hash The hash of the commit to scroll to.
	 * @param alwaysCenterCommit TRUE => Always scroll the view to be centered on the commit. FALSE => Don't scroll the view if the commit is already within the visible portion of commits.
	 * @param flash Should the commit flash after it has been scrolled to.
	 */
	public scrollToCommit(hash: string, alwaysCenterCommit: boolean, flash: boolean = false) {
		this.ensureRows(hash);
		const elem = findCommitElemWithId(getCommitElems(), this.getCommitId(hash));
		if (elem === null) return;

		let elemTop = this.controlsElem.clientHeight + elem.offsetTop;
		if (alwaysCenterCommit || elemTop - 8 < this.viewElem.scrollTop || elemTop + 32 - this.viewElem.clientHeight > this.viewElem.scrollTop) {
			this.viewElem.scroll(0, this.controlsElem.clientHeight + elem.offsetTop + 12 - this.viewElem.clientHeight / 2);
		}

		if (flash && !elem.classList.contains('flash')) {
			elem.classList.add('flash');
			setTimeout(() => {
				elem.classList.remove('flash');
			}, 850);
		}
	}

	private loadMoreCommits() {
		this.footerElem.innerHTML = '<h2 id="loadingHeader">' + SVG_ICONS.loading + `${localize('Loading ...')}</h2>`;
		this.maxCommits += this.config.loadMoreCommits;
		this.saveState();
		this.requestLoadRepoInfoAndCommits(false, true);
	}

	private alignTableHeaderToControls() {
		if (!this.tableColHeadersElem) {
			return;
		}
	}


	/* Observers */

	private observeWindowSizeChanges() {
		let windowWidth = window.outerWidth, windowHeight = window.outerHeight;
		window.addEventListener('resize', () => {
			this.scheduleWindow();
			if (windowWidth === window.outerWidth && windowHeight === window.outerHeight) {
				this.renderGraph();
			} else {
				windowWidth = window.outerWidth;
				windowHeight = window.outerHeight;
			}

			if (this.config.stickyHeader) {
				this.alignTableHeaderToControls();
			}
		});
	}

	private observeWebviewStyleChanges() {
		let fontFamily = getVSCodeStyle(CSS_PROP_FONT_FAMILY),
			editorFontFamily = getVSCodeStyle(CSS_PROP_EDITOR_FONT_FAMILY),
			findMatchColour = getVSCodeStyle(CSS_PROP_FIND_MATCH_HIGHLIGHT_BACKGROUND),
			selectionBackgroundColor = !!getVSCodeStyle(CSS_PROP_SELECTION_BACKGROUND);

		const setFlashColour = (colour: string) => {
			document.body.style.setProperty('--git-graph-flashPrimary', modifyColourOpacity(colour, 0.7));
			document.body.style.setProperty('--git-graph-flashSecondary', modifyColourOpacity(colour, 0.5));
		};
		const setSelectionBackgroundColorExists = () => {
			alterClass(document.body, 'selection-background-color-exists', selectionBackgroundColor);
		};

		setFlashColour(findMatchColour);
		setSelectionBackgroundColorExists();

		(new MutationObserver(() => {
			let ff = getVSCodeStyle(CSS_PROP_FONT_FAMILY),
				eff = getVSCodeStyle(CSS_PROP_EDITOR_FONT_FAMILY),
				fmc = getVSCodeStyle(CSS_PROP_FIND_MATCH_HIGHLIGHT_BACKGROUND),
				sbc = !!getVSCodeStyle(CSS_PROP_SELECTION_BACKGROUND);

			if (ff !== fontFamily || eff !== editorFontFamily) {
				fontFamily = ff;
				editorFontFamily = eff;
				this.repoDropdown.refresh();
				this.branchDropdown.refresh();
				this.authorDropdown.refresh();
			}
			if (fmc !== findMatchColour) {
				findMatchColour = fmc;
				setFlashColour(findMatchColour);
			}
			if (selectionBackgroundColor !== sbc) {
				selectionBackgroundColor = sbc;
				setSelectionBackgroundColorExists();
			}
		})).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
	}

	private observeViewScroll() {
		let active = this.viewElem.scrollTop > 0, timeout: NodeJS.Timeout | null = null;
		this.viewElem.addEventListener('scroll', () => {
			this.scheduleWindow();
			const scrollTop = this.viewElem.scrollTop;
			if (active !== scrollTop > 0) {
				active = scrollTop > 0;
			}

			if (this.config.loadMoreCommitsAutomatically && this.moreCommitsAvailable && !this.currentRepoRefreshState.inProgress) {
				const viewHeight = this.viewElem.clientHeight, contentHeight = this.viewElem.scrollHeight;
				if (scrollTop > 0 && viewHeight > 0 && contentHeight > 0 && (scrollTop + viewHeight) >= contentHeight - 25) {
					// If the user has scrolled such that the bottom of the visible view is within 25px of the end of the content, load more commits.
					this.loadMoreCommits();
				}
			}

			if (timeout !== null) clearTimeout(timeout);
			timeout = setTimeout(() => {
				this.scrollTop = scrollTop;
				this.saveState();
				timeout = null;
			}, 250);
		});
	}

	private observeKeyboardEvents() {
		document.addEventListener('keydown', (e) => {
			if (contextMenu.isOpen()) {
				if (e.key === 'Escape') {
					contextMenu.close();
					handledEvent(e);
				}
			} else if (dialog.isOpen()) {
				if (e.key === 'Escape') {
					dialog.close();
					handledEvent(e);
				} else if (e.keyCode ? e.keyCode === 13 : e.key === 'Enter') {
					// Use keyCode === 13 to detect 'Enter' events if available (for compatibility with IME Keyboards used by Chinese / Japanese / Korean users)
					dialog.submit();
					handledEvent(e);
				}
			} else if (this.expandedCommit !== null && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
				const curHashIndex = this.commitLookup[this.expandedCommit.commitHash];
				let newHashIndex = -1;

				if (e.ctrlKey || e.metaKey) {
					// Up / Down navigates according to the order of commits on the branch
					if (e.shiftKey) {
						// Follow commits on alternative branches when possible
						if (e.key === 'ArrowUp') {
							newHashIndex = this.graph.getAlternativeChildIndex(curHashIndex);
						} else if (e.key === 'ArrowDown') {
							newHashIndex = this.graph.getAlternativeParentIndex(curHashIndex);
						}
					} else {
						// Follow commits on the same branch
						if (e.key === 'ArrowUp') {
							newHashIndex = this.graph.getFirstChildIndex(curHashIndex);
						} else if (e.key === 'ArrowDown') {
							newHashIndex = this.graph.getFirstParentIndex(curHashIndex);
						}
					}
				} else {
					// Up / Down navigates according to the order of commits in the table
					if (e.key === 'ArrowUp' && curHashIndex > 0) {
						newHashIndex = curHashIndex - 1;
					} else if (e.key === 'ArrowDown' && curHashIndex < this.commits.length - 1) {
						newHashIndex = curHashIndex + 1;
					}
				}

				if (newHashIndex > -1) {
					handledEvent(e);
					this.ensureRows(this.commits[newHashIndex].hash);
					const elem = findCommitElemWithId(getCommitElems(), newHashIndex);
					if (elem !== null) {
						this.clearCommitSelection();
						this.toggleCommitSelection(this.commits[newHashIndex].hash, elem);
						this.loadCommitDetails(elem);
					}
				}
			} else if (e.key && (e.ctrlKey || e.metaKey)) {
				const key = e.key.toLowerCase(), keybindings = this.config.keybindings;
				if (key === keybindings.scrollToStash) {
					this.scrollToStash(!e.shiftKey);
					handledEvent(e);
				} else if (!e.shiftKey) {
					if (key === keybindings.refresh) {
						this.refresh(true, true);
						handledEvent(e);
					} else if (key === keybindings.find) {
						this.findWidget.show(true);
						handledEvent(e);
					} else if (key === keybindings.scrollToHead && this.commitHead !== null) {
						this.scrollToCommit(this.commitHead, true, true);
						handledEvent(e);
					}
				}
			} else if (e.key === 'Escape') {
				if (this.repoDropdown.isOpen()) {
					this.repoDropdown.close();
					handledEvent(e);
				} else if (this.branchDropdown.isOpen()) {
					this.branchDropdown.close();
					handledEvent(e);
				} else if (this.authorDropdown.isOpen()) {
					this.authorDropdown.close();
					handledEvent(e);
				} else if (this.settingsWidget.isVisible()) {
					this.settingsWidget.close();
					handledEvent(e);
				} else if (this.findWidget.isVisible()) {
					this.findWidget.close();
					handledEvent(e);
				} else if (this.expandedCommit !== null) {
					this.closeCommitDetails(true);
					handledEvent(e);
				}
			}
		});
	}

	private observeUrls() {
		const followInternalLink = (e: MouseEvent) => {
			if (e.target !== null && isInternalUrlElem(<Element>e.target)) {
				const value = unescapeHtml((<HTMLElement>e.target).dataset.value!);
				switch ((<HTMLElement>e.target).dataset.type!) {
					case 'commit':
						if (typeof this.commitLookup[value] === 'number' && (this.expandedCommit === null || this.expandedCommit.commitHash !== value || this.expandedCommit.compareWithHash !== null)) {
							this.ensureRows(value);
							const elem = findCommitElemWithId(getCommitElems(), this.commitLookup[value]);
							if (elem !== null) this.loadCommitDetails(elem);
						}
						break;
				}
			}
		};

		document.body.addEventListener('click', followInternalLink);

		document.body.addEventListener('contextmenu', (e: MouseEvent) => {
			if (e.target === null) return;
			const eventTarget = <Element>e.target;

			const isExternalUrl = isExternalUrlElem(eventTarget), isInternalUrl = isInternalUrlElem(eventTarget);
			if (isExternalUrl || isInternalUrl) {
				const viewElem: HTMLElement | null = eventTarget.closest('#view');
				let eventElem: HTMLElement | null;

				let target: (ContextMenuTarget & CommitTarget) | RepoTarget, isInDialog = false;
				if (this.expandedCommit !== null && eventTarget.closest('#cdv') !== null) {
					// URL is in the Commit Details View
					target = {
						type: TargetType.CommitDetailsView,
						hash: this.expandedCommit.commitHash,
						index: this.commitLookup[this.expandedCommit.commitHash],
						elem: <HTMLElement>eventTarget
					};
					GitGraphView.closeCdvContextMenuIfOpen(this.expandedCommit);
					this.expandedCommit.contextMenuOpen.summary = true;
				} else if ((eventElem = eventTarget.closest('.commit')) !== null) {
					// URL is in the Commits
					const commit = this.getCommitOfElem(eventElem);
					if (commit === null) return;
					target = {
						type: TargetType.Commit,
						hash: commit.hash,
						index: parseInt(eventElem.dataset.id!),
						elem: <HTMLElement>eventTarget
					};
				} else {
					// URL is in a dialog
					target = {
						type: TargetType.Repo
					};
					isInDialog = true;
				}

				handledEvent(e);
				contextMenu.show([
					[
						{
							title: localize('Open URL'),
							visible: isExternalUrl,
							onClick: () => {
								sendMessage({ command: 'openExternalUrl', url: (<HTMLAnchorElement>eventTarget).href });
							}
						},
						{
							title: localize('Follow Internal Link'),
							visible: isInternalUrl,
							onClick: () => followInternalLink(e)
						},
						{
							title: localize('Copy URL to Clipboard'),
							visible: isExternalUrl,
							onClick: () => {
								sendMessage({ command: 'copyToClipboard', type: 'External URL', data: (<HTMLAnchorElement>eventTarget).href });
							}
						}
					]
				], false, target, e, viewElem || document.body, () => {
					if (target.type === TargetType.CommitDetailsView && this.expandedCommit !== null) {
						this.expandedCommit.contextMenuOpen.summary = false;
					}
				}, isInDialog ? 'dialogContextMenu' : null);
			}
		});
	}

	private observeTableEvents() {

		// Register Click Event Handler
		this.tableElem.addEventListener('click', (e: MouseEvent) => {
			if (e.target === null) return;
			const eventTarget = <Element>e.target;
			if (isUrlElem(eventTarget)) return;
			let eventElem: HTMLElement | null;

			if ((eventElem = eventTarget.closest('.gitRef')) !== null) {
				// .gitRef was clicked
				e.stopPropagation();
				if (contextMenu.isOpen()) {
					contextMenu.close();
				}

			} else if ((eventElem = eventTarget.closest('.commit')) !== null) {
				// .commit was clicked
				const commit = this.getCommitOfElem(eventElem);
				if (commit === null) return;

				const mouseEvent = <MouseEvent>e;

				if (mouseEvent.shiftKey) {
					if (this.selectedCommits.size > 0) {
						// Shift-click: select range from first selected commit
						const anchorCommit = Array.from(this.selectedCommits)[0];
						this.selectCommitRange(anchorCommit, commit.hash);

						// Check if exactly 2 commits are selected to show diff
						if (this.selectedCommits.size === 2) {
							// Get the two selected commits
							const selectedHashes = Array.from(this.selectedCommits);
							this.ensureRows(...selectedHashes);
							const commitElems = selectedHashes.map(hash => {
								const index = this.commitLookup[hash];
								return document.querySelector(`tr.commit[data-id="${index}"]`) as HTMLElement;
							}).filter(elem => elem !== null);

							if (commitElems.length === 2) {
								// Load comparison between the two commits
								const [firstIndex, secondIndex] = selectedHashes.map(hash => this.commitLookup[hash]);
								if (firstIndex < secondIndex) {
									this.loadCommitComparison(commitElems[1], commitElems[0]);
								} else {
									this.loadCommitComparison(commitElems[0], commitElems[1]);
								}
							}
						} else if (this.selectedCommits.size > 2) {
							// More than 2 commits selected, close any open details
							this.closeCommitDetails(true);
						}
					} else {
						// No commits selected, just select this one
						this.toggleCommitSelection(commit.hash, eventElem);
					}
				} else if (mouseEvent.ctrlKey || mouseEvent.metaKey) {
					// Ctrl/Cmd-click: toggle individual commit selection
					this.toggleCommitSelection(commit.hash, eventElem);

					// Check if exactly 2 commits are selected to show diff
					if (this.selectedCommits.size === 2) {
						// Get the two selected commits
						const selectedHashes = Array.from(this.selectedCommits);
						this.ensureRows(...selectedHashes);
						const commitElems = selectedHashes.map(hash => {
							const index = this.commitLookup[hash];
							return document.querySelector(`tr.commit[data-id="${index}"]`) as HTMLElement;
						}).filter(elem => elem !== null);

						if (commitElems.length === 2) {
							// Load comparison between the two commits
							const [firstIndex, secondIndex] = selectedHashes.map(hash => this.commitLookup[hash]);
							if (firstIndex < secondIndex) {
								this.loadCommitComparison(commitElems[1], commitElems[0]);
							} else {
								this.loadCommitComparison(commitElems[0], commitElems[1]);
							}
						}
					} else if (this.selectedCommits.size > 2) {
						// More than 2 commits selected, close any open details
						this.closeCommitDetails(true);
					}
				} else if (this.expandedCommit !== null) {
					if (this.expandedCommit.commitHash === commit.hash) {
						this.closeCommitDetails(true);
					} else {
						// Regular click with details open: select only this commit and load details
						this.clearCommitSelection();
						this.toggleCommitSelection(commit.hash, eventElem);
						this.loadCommitDetails(eventElem);
					}
				} else {
					// Regular click: select only this commit and load details
					this.clearCommitSelection();
					this.toggleCommitSelection(commit.hash, eventElem);
					this.loadCommitDetails(eventElem);
				}
			}
		});

		// Register Double Click Event Handler
		this.tableElem.addEventListener('dblclick', (e: MouseEvent) => {
			if (e.target === null) return;
			const eventTarget = <Element>e.target;
			if (isUrlElem(eventTarget)) return;
			let eventElem: HTMLElement | null;

			if ((eventElem = eventTarget.closest('.gitRef')) !== null) {
				// .gitRef was double clicked
				e.stopPropagation();
				closeDialogAndContextMenu();
				const commitElem = <HTMLElement>eventElem.closest('.commit')!;
				const commit = this.getCommitOfElem(commitElem);
				if (commit === null) return;

				if (eventElem.classList.contains(CLASS_REF_HEAD) || eventElem.classList.contains(CLASS_REF_REMOTE)) {
					let sourceElem = <HTMLElement>eventElem.children[1];
					let refName = unescapeHtml(eventElem.dataset.name!), isHead = eventElem.classList.contains(CLASS_REF_HEAD), isRemoteCombinedWithHead = eventTarget.classList.contains('gitRefHeadRemote');
					if (isHead && isRemoteCombinedWithHead) {
						refName = unescapeHtml((<HTMLElement>eventTarget).dataset.fullref!);
						sourceElem = <HTMLElement>eventTarget;
						isHead = false;
					}

					const target: ContextMenuTarget & DialogTarget & RefTarget = {
						type: TargetType.Ref,
						hash: commit.hash,
						index: parseInt(commitElem.dataset.id!),
						ref: refName,
						elem: sourceElem
					};

					this.checkoutBranchAction(refName, isHead ? null : unescapeHtml((isRemoteCombinedWithHead ? <HTMLElement>eventTarget : eventElem).dataset.remote!), null, target);
				}
			}
		});

		// Register ContextMenu Event Handler
		this.tableElem.addEventListener('contextmenu', (e: Event) => {
			if (e.target === null) return;
			const eventTarget = <Element>e.target;
			if (isUrlElem(eventTarget)) return;
			let eventElem: HTMLElement | null;

			if ((eventElem = eventTarget.closest('.gitRef')) !== null) {
				// .gitRef was right clicked
				handledEvent(e);
				const commitElem = <HTMLElement>eventElem.closest('.commit')!;
				const commit = this.getCommitOfElem(commitElem);
				if (commit === null) return;

				const target: ContextMenuTarget & DialogTarget & RefTarget = {
					type: TargetType.Ref,
					hash: commit.hash,
					index: parseInt(commitElem.dataset.id!),
					ref: unescapeHtml(eventElem.dataset.name!),
					elem: <HTMLElement>eventElem.children[1]
				};

				let actions: ContextMenuActions;
				if (eventElem.classList.contains(CLASS_REF_STASH)) {
					actions = this.getStashContextMenuActions(target);
				} else if (eventElem.classList.contains(CLASS_REF_TAG)) {
					actions = this.getTagContextMenuActions(eventElem.dataset.tagtype === 'annotated', target);
				} else {
					let isHead = eventElem.classList.contains(CLASS_REF_HEAD), isRemoteCombinedWithHead = eventTarget.classList.contains('gitRefHeadRemote');
					if (isHead && isRemoteCombinedWithHead) {
						target.ref = unescapeHtml((<HTMLElement>eventTarget).dataset.fullref!);
						target.elem = <HTMLElement>eventTarget;
						isHead = false;
					}
					if (isHead) {
						actions = this.getBranchContextMenuActions(target);
					} else {
						const remote = unescapeHtml((isRemoteCombinedWithHead ? <HTMLElement>eventTarget : eventElem).dataset.remote!);
						actions = this.getRemoteBranchContextMenuActions(remote, target);
					}
				}

				contextMenu.show(actions, false, target, <MouseEvent>e, this.viewElem);

			} else if ((eventElem = eventTarget.closest('.commit')) !== null) {
				// .commit was right clicked
				handledEvent(e);
				const commit = this.getCommitOfElem(eventElem);
				if (commit === null) return;

				// Close any open commit details to avoid visual confusion
				// The commitDetailsOpen class can make commits appear selected
				if (this.expandedCommit !== null && this.expandedCommit.commitHash !== commit.hash) {
					this.closeCommitDetails(false);
				}

				// Only clear and select if the commit is not already selected
				if (!this.selectedCommits.has(commit.hash)) {
					this.clearCommitSelection();
					this.toggleCommitSelection(commit.hash, eventElem);
				}

				// If the commit is already selected, keep the current selection for multi-select context menu
				const target: ContextMenuTarget & DialogTarget & CommitTarget = {
					type: TargetType.Commit,
					hash: commit.hash,
					index: parseInt(eventElem.dataset.id!),
					elem: eventElem
				};

				let actions: ContextMenuActions;
				if (commit.hash === UNCOMMITTED) {
					actions = this.getUncommittedChangesContextMenuActions(target);
				} else if (commit.stash !== null) {
					target.ref = commit.stash.selector;
					actions = this.getStashContextMenuActions(<RefTarget>target);
				} else {
					if (this.selectedCommits.size > 1 && this.selectedCommits.has(commit.hash)) {
						actions = this.getMultiSelectCommitContextMenuActions(target);
					} else {
						actions = this.getCommitContextMenuActions(target);
					}
				}

				contextMenu.show(actions, false, target, <MouseEvent>e, this.viewElem);
			}
		});
	}


	/* Commit Details View */

	public loadCommitDetails(commitElem: HTMLElement) {
		const commit = this.getCommitOfElem(commitElem);
		if (commit === null) return;

		this.closeCommitDetails(false);
		this.saveExpandedCommitLoading(parseInt(commitElem.dataset.id!), commit.hash, commitElem, null, null);
		commitElem.classList.add(CLASS_COMMIT_DETAILS_OPEN);
		this.renderCommitDetailsView(false);
		this.requestCommitDetails(commit.hash, false);
	}

	public closeCommitDetails(saveAndRender: boolean) {
		const expandedCommit = this.expandedCommit;
		if (expandedCommit === null) return;

		const elem = document.getElementById('cdv'), isDocked = this.isCdvDocked();
		if (elem !== null) {
			elem.remove();
		}
		if (isDocked) {
			this.viewElem.style.bottom = '0px';
		}
		if (expandedCommit.commitElem !== null) {
			expandedCommit.commitElem.classList.remove(CLASS_COMMIT_DETAILS_OPEN);
		}
		if (expandedCommit.compareWithElem !== null) {
			expandedCommit.compareWithElem.classList.remove(CLASS_COMMIT_DETAILS_OPEN);
		}
		GitGraphView.closeCdvContextMenuIfOpen(expandedCommit);
		this.expandedCommit = null;
		if (saveAndRender) {
			this.saveState();
			if (!isDocked) {
				this.scheduleWindow();
				this.renderGraph();
			}
		}
	}

	public showCommitDetails(commitDetails: GG.GitCommitDetails, fileTree: FileTreeFolder, avatar: string | null, codeReview: GG.CodeReview | null, lastViewedFile: string | null, refresh: boolean) {
		const expandedCommit = this.expandedCommit;
		if (expandedCommit === null || expandedCommit.commitElem === null || expandedCommit.commitHash !== commitDetails.hash || expandedCommit.compareWithHash !== null) return;

		if (!this.isCdvDocked()) {
			const elem = document.getElementById('cdv');
			if (elem !== null) elem.remove();
		}

		expandedCommit.commitDetails = commitDetails;
		if (haveFilesChanged(expandedCommit.fileChanges, commitDetails.fileChanges)) {
			expandedCommit.fileChanges = commitDetails.fileChanges;
			expandedCommit.fileTree = fileTree;
			GitGraphView.closeCdvContextMenuIfOpen(expandedCommit);
		}
		expandedCommit.avatar = avatar;
		expandedCommit.codeReview = codeReview;
		if (!refresh) {
			expandedCommit.lastViewedFile = lastViewedFile;
		}
		expandedCommit.commitElem.classList.add(CLASS_COMMIT_DETAILS_OPEN);
		expandedCommit.loading = false;
		this.saveState();

		this.renderCommitDetailsView(refresh);
	}

	public createFileTree(gitFiles: ReadonlyArray<GG.GitFileChange>, codeReview: GG.CodeReview | null) {
		let contents: FileTreeFolderContents = {}, i, j, path, absPath, cur: FileTreeFolder;
		let files: FileTreeFolder = { type: 'folder', name: '', folderPath: '', contents: contents, open: true, reviewed: true };

		for (i = 0; i < gitFiles.length; i++) {
			cur = files;
			path = gitFiles[i].newFilePath.split('/');
			absPath = this.currentRepo;
			for (j = 0; j < path.length; j++) {
				absPath += '/' + path[j];
				if (typeof this.gitRepos[absPath] !== 'undefined') {
					if (typeof cur.contents[path[j]] === 'undefined') {
						cur.contents[path[j]] = { type: 'repo', name: path[j], path: absPath };
					}
					break;
				} else if (j < path.length - 1) {
					if (typeof cur.contents[path[j]] === 'undefined') {
						contents = {};
						cur.contents[path[j]] = { type: 'folder', name: path[j], folderPath: absPath.substring(this.currentRepo.length + 1), contents: contents, open: true, reviewed: true };
					}
					cur = <FileTreeFolder>cur.contents[path[j]];
				} else if (path[j] !== '') {
					cur.contents[path[j]] = { type: 'file', name: path[j], index: i, reviewed: codeReview === null || !codeReview.remainingFiles.includes(gitFiles[i].newFilePath) };
				}
			}
		}
		if (codeReview !== null) calcFileTreeFoldersReviewed(files);
		return files;
	}


	/* Commit Comparison View */

	private loadCommitComparison(commitElem: HTMLElement, compareWithElem: HTMLElement) {
		const commit = this.getCommitOfElem(commitElem);
		const compareWithCommit = this.getCommitOfElem(compareWithElem);

		if (commit !== null && compareWithCommit !== null) {
			if (this.expandedCommit !== null) {
				if (this.expandedCommit.commitHash !== commit.hash) {
					this.closeCommitDetails(false);
				} else if (this.expandedCommit.compareWithHash !== compareWithCommit.hash) {
					this.closeCommitComparison(false);
				}
			}

			this.saveExpandedCommitLoading(parseInt(commitElem.dataset.id!), commit.hash, commitElem, compareWithCommit.hash, compareWithElem);
			commitElem.classList.add(CLASS_COMMIT_DETAILS_OPEN);
			compareWithElem.classList.add(CLASS_COMMIT_DETAILS_OPEN);
			this.renderCommitDetailsView(false);
			this.requestCommitComparison(commit.hash, compareWithCommit.hash, false);
		}
	}

	public closeCommitComparison(saveAndRequestCommitDetails: boolean) {
		const expandedCommit = this.expandedCommit;
		if (expandedCommit === null || expandedCommit.compareWithHash === null) return;

		if (expandedCommit.compareWithElem !== null) {
			expandedCommit.compareWithElem.classList.remove(CLASS_COMMIT_DETAILS_OPEN);
		}
		GitGraphView.closeCdvContextMenuIfOpen(expandedCommit);
		if (saveAndRequestCommitDetails) {
			if (expandedCommit.commitElem !== null) {
				this.saveExpandedCommitLoading(expandedCommit.index, expandedCommit.commitHash, expandedCommit.commitElem, null, null);
				this.renderCommitDetailsView(false);
				this.requestCommitDetails(expandedCommit.commitHash, false);
			} else {
				this.closeCommitDetails(true);
			}
		}
	}

	public showCommitComparison(commitHash: string, compareWithHash: string, fileChanges: ReadonlyArray<GG.GitFileChange>, fileTree: FileTreeFolder, codeReview: GG.CodeReview | null, lastViewedFile: string | null, refresh: boolean) {
		const expandedCommit = this.expandedCommit;
		if (expandedCommit === null || expandedCommit.commitElem === null || expandedCommit.compareWithElem === null || expandedCommit.commitHash !== commitHash || expandedCommit.compareWithHash !== compareWithHash) return;

		if (haveFilesChanged(expandedCommit.fileChanges, fileChanges)) {
			expandedCommit.fileChanges = fileChanges;
			expandedCommit.fileTree = fileTree;
			GitGraphView.closeCdvContextMenuIfOpen(expandedCommit);
		}
		expandedCommit.codeReview = codeReview;
		if (!refresh) {
			expandedCommit.lastViewedFile = lastViewedFile;
		}
		expandedCommit.commitElem.classList.add(CLASS_COMMIT_DETAILS_OPEN);
		expandedCommit.compareWithElem.classList.add(CLASS_COMMIT_DETAILS_OPEN);
		expandedCommit.loading = false;
		this.saveState();

		this.renderCommitDetailsView(refresh);
	}


	/* Render Commit Details / Comparison View */

	private renderCommitDetailsView(refresh: boolean) {
		const expandedCommit = this.expandedCommit;
		if (expandedCommit === null || expandedCommit.commitElem === null) return;

		let elem = document.getElementById('cdv'), html = '<div id="cdvContent">', isDocked = this.isCdvDocked();
		const commitOrder = this.getCommitOrder(expandedCommit.commitHash, expandedCommit.compareWithHash === null ? expandedCommit.commitHash : expandedCommit.compareWithHash);
		const codeReviewPossible = !expandedCommit.loading && commitOrder.to !== UNCOMMITTED;
		const externalDiffPossible = !expandedCommit.loading && (expandedCommit.compareWithHash !== null || this.commits[this.commitLookup[expandedCommit.commitHash]].parents.length > 0);

		if (elem === null) {
			elem = document.createElement(isDocked ? 'div' : 'tr');
			elem.id = 'cdv';
			elem.className = isDocked ? 'docked' : 'inline';
			this.setCdvHeight(elem, isDocked);
			if (isDocked) {
				document.body.appendChild(elem);
			} else {
				insertAfter(elem, expandedCommit.commitElem);
			}
		}

		if (expandedCommit.loading) {
			html += '<div id="cdvFiles"></div><div id="cdvLoading">' + SVG_ICONS.loading + ` ${localize('Loading')} ` + (expandedCommit.compareWithHash === null ? expandedCommit.commitHash !== UNCOMMITTED ? localize('Commit Details') : localize('Uncommitted Changes') : localize('Commit Comparison')) + ' ...</div>';
		} else {
			html += '<div id="cdvSummary">';
			if (expandedCommit.compareWithHash === null) {
				// Commit details should be shown
				if (expandedCommit.commitHash !== UNCOMMITTED) {
					const textFormatter = new TextFormatter(this.commits, this.gitRepos[this.currentRepo].issueLinkingConfig, {
						commits: true,
						emoji: true,
						issueLinking: true,
						markdown: this.config.markdown,
						multiline: true,
						urls: true
					});
					const commitDetails = expandedCommit.commitDetails!;
					const parents = commitDetails.parents.length > 0
						? commitDetails.parents.map((parent) => {
							const escapedParent = escapeHtml(parent);
							return typeof this.commitLookup[parent] === 'number'
								? '<span class="' + CLASS_INTERNAL_URL + '" data-type="commit" data-value="' + escapedParent + '" tabindex="-1">' + escapedParent + '</span>'
								: escapedParent;
						}).join(', ')
						: localize('None');
					html += '<span class="cdvSummaryTop' + (expandedCommit.avatar !== null ? ' withAvatar' : '') + '"><span class="cdvSummaryTopRow"><span class="cdvSummaryKeyValues">'
						+ `<b>${localize('Commit:')} </b>` + escapeHtml(commitDetails.hash) + '<br>'
						+ `<b>${localize('Parents:')} </b>` + parents + '<br>'
						+ `<b>${localize('Author:')} </b>` + escapeHtml(commitDetails.author) + (commitDetails.authorEmail !== '' ? ' &lt;<a class="' + CLASS_EXTERNAL_URL + '" href="mailto:' + escapeHtml(commitDetails.authorEmail) + '" tabindex="-1">' + escapeHtml(commitDetails.authorEmail) + '</a>&gt;' : '') + '<br>'
						+ (commitDetails.authorDate !== commitDetails.committerDate ? `<b>${localize('Author Date:')} </b>` + formatLongDate(commitDetails.authorDate) + '<br>' : '')
						+ `<b>${localize('Committer:')} </b>` + escapeHtml(commitDetails.committer) + (commitDetails.committerEmail !== '' ? ' &lt;<a class="' + CLASS_EXTERNAL_URL + '" href="mailto:' + escapeHtml(commitDetails.committerEmail) + '" tabindex="-1">' + escapeHtml(commitDetails.committerEmail) + '</a>&gt;' : '') + (commitDetails.signature !== null ? generateSignatureHtml(commitDetails.signature) : '') + '<br>'
						+ '<b>' + (commitDetails.authorDate !== commitDetails.committerDate ? `${localize('Committer')} ` : '') + `${localize('Date:')} </b>` + formatLongDate(commitDetails.committerDate)
						+ '</span>'
						+ (expandedCommit.avatar !== null ? '<span class="cdvSummaryAvatar"><img src="' + expandedCommit.avatar + '"></span>' : '')
						+ '</span></span><br><br>' + textFormatter.format(commitDetails.body);
				} else {
					html += localize('Displaying all uncommitted changes.');
				}
			} else {
				// Commit comparison should be shown
				html += `${localize('Displaying all changes from')} <b>` + commitOrder.from + `</b> ${localize('to')} <b>` + (commitOrder.to !== UNCOMMITTED ? commitOrder.to : localize('Uncommitted Changes')) + '</b>.';
			}
			html += '</div><div id="cdvFiles">' + (!isDocked ? '<div id="cdvSummaryToggleBtn">' + SVG_ICONS.collapse + '</div>' : '') + '<div id="cdvFilesViewWrapper"><div id="cdvFilesView">' + generateFileViewHtml(expandedCommit.fileTree!, expandedCommit.fileChanges!, expandedCommit.lastViewedFile, expandedCommit.contextMenuOpen.fileView, this.getFileViewType(), commitOrder.to === UNCOMMITTED) + '</div></div></div><div id="cdvDivider"></div>';
		}
		html += `</div><div id="cdvControls"><div id="cdvClose" class="cdvControlBtn" title="${localize('Close')}">` + SVG_ICONS.close + '</div>' +
			(codeReviewPossible ? '<div id="cdvCodeReview" class="cdvControlBtn">' + SVG_ICONS.review + '</div>' : '') +
			(!expandedCommit.loading ? `<div id="cdvFileViewTypeList" class="cdvControlBtn cdvFileViewTypeBtn" title="${localize('File List View')}">` + SVG_ICONS.fileList + `</div><div id="cdvFileViewTypeTree" class="cdvControlBtn cdvFileViewTypeBtn" title="${localize('File Tree View')}">` + SVG_ICONS.fileTree + `</div><div id="cdvCollapse" class="cdvControlBtn cdvFolderBtn" title="${localize('Collapse/Expand Folders')}">` + SVG_ICONS.collapseAll + `</div><div id="cdvExpand" class="cdvControlBtn cdvFolderBtn" title="${localize('Expand Folders')}">` + SVG_ICONS.expandAll + '</div>' : '') +
			(externalDiffPossible ? '<div id="cdvExternalDiff" class="cdvControlBtn">' + SVG_ICONS.linkExternal + '</div>' : '') +
			'</div><div class="cdvHeightResize"></div>';

		elem.innerHTML = isDocked ? html : '<td><div class="cdvHeightResize"></div></td><td colspan="' + (this.getNumColumns() - 1) + '"><div id="cdvContentWrapper">' + html + '</div></td>';
		this.setCdvDivider();
		this.setCdvHeight(elem, isDocked);
		if (!isDocked) this.renderGraph();
		this.scheduleWindow();

		if (!refresh) {
			if (isDocked) {
				if (!this.config.commitDetailsView.autoScroll) {
					// Do not auto-scroll when opening details (docked)
				} else {
					let elemTop = this.controlsElem.clientHeight + expandedCommit.commitElem.offsetTop;
					if (elemTop - 8 < this.viewElem.scrollTop) {
						// Commit is above what is visible on screen
						this.viewElem.scroll(0, elemTop - 8);
					} else if (elemTop - this.viewElem.clientHeight + 32 > this.viewElem.scrollTop) {
						// Commit is below what is visible on screen
						this.viewElem.scroll(0, elemTop - this.viewElem.clientHeight + 32);
					}
				}
			} else {
				let elemTop = this.controlsElem.clientHeight + elem.offsetTop, cdvHeight = this.gitRepos[this.currentRepo].cdvHeight;
				if (!this.config.commitDetailsView.autoScroll) {
					// Do not auto-scroll when opening details (inline)
				} else if (this.config.commitDetailsView.autoCenter) {
					// Center Commit Detail View setting is enabled
					// elemTop - commit height [24px] + (commit details view height + commit height [24px]) / 2 - (view height) / 2
					this.viewElem.scroll(0, elemTop - 12 + (cdvHeight - this.viewElem.clientHeight) / 2);
				} else if (elemTop - 32 < this.viewElem.scrollTop) {
					// Commit Detail View is opening above what is visible on screen
					// elemTop - commit height [24px] - desired gap from top [8px] < view scroll offset
					this.viewElem.scroll(0, elemTop - 32);
				} else if (elemTop + cdvHeight - this.viewElem.clientHeight + 8 > this.viewElem.scrollTop) {
					// Commit Detail View is opening below what is visible on screen
					// elemTop + commit details view height + desired gap from bottom [8px] - view height > view scroll offset
					this.viewElem.scroll(0, elemTop + cdvHeight - this.viewElem.clientHeight + 8);
				}
			}
		}

		this.makeCdvResizable();
		document.getElementById('cdvClose')!.addEventListener('click', () => {
			this.closeCommitDetails(true);
		});

		if (!expandedCommit.loading) {
			this.makeCdvFileViewInteractive();
			this.renderCdvFileViewTypeBtns();
			this.renderCdvExternalDiffBtn();
			this.makeCdvDividerDraggable();

			observeElemScroll('cdvSummary', expandedCommit.scrollTop.summary, (scrollTop) => {
				if (this.expandedCommit === null) return;
				this.expandedCommit.scrollTop.summary = scrollTop;
				if (this.expandedCommit.contextMenuOpen.summary) {
					this.expandedCommit.contextMenuOpen.summary = false;
					contextMenu.close();
				}
			}, () => this.saveState());

			observeElemScroll('cdvFilesViewWrapper', expandedCommit.scrollTop.fileView, (scrollTop) => {
				if (this.expandedCommit === null) return;
				this.expandedCommit.scrollTop.fileView = scrollTop;
				if (this.expandedCommit.contextMenuOpen.fileView > -1) {
					this.expandedCommit.contextMenuOpen.fileView = -1;
					contextMenu.close();
				}
			}, () => this.saveState());

			document.getElementById('cdvFileViewTypeTree')!.addEventListener('click', () => {
				this.changeFileViewType(GG.FileViewType.Tree);
			});

			document.getElementById('cdvFileViewTypeList')!.addEventListener('click', () => {
				this.changeFileViewType(GG.FileViewType.List);
			});
			document.getElementById('cdvCollapse')!.addEventListener('click', () => {
				this.openFolders(false);
			});
			document.getElementById('cdvExpand')!.addEventListener('click', () => {
				this.openFolders(true);
			});
			let cdvSummaryToggleBtn = document.getElementById('cdvSummaryToggleBtn');
			if (cdvSummaryToggleBtn !== null) cdvSummaryToggleBtn.addEventListener('click', () => {
				this.gitRepos[this.currentRepo].isCdvSummaryHidden = !(this.gitRepos[this.currentRepo].isCdvSummaryHidden);
				this.saveRepoState();
				this.hideCdvSummary(this.gitRepos[this.currentRepo].isCdvSummaryHidden);
			});
			this.hideCdvSummary(this.gitRepos[this.currentRepo].isCdvSummaryHidden);

			if (codeReviewPossible) {
				this.renderCodeReviewBtn();
				document.getElementById('cdvCodeReview')!.addEventListener('click', (e) => {
					const expandedCommit = this.expandedCommit;
					if (expandedCommit === null || e.target === null) return;
					let sourceElem = <HTMLElement>(<Element>e.target).closest('#cdvCodeReview')!;
					if (sourceElem.classList.contains(CLASS_ACTIVE)) {
						sendMessage({ command: 'endCodeReview', repo: this.currentRepo, id: expandedCommit.codeReview!.id });
						this.endCodeReview();
					} else {
						const commitOrder = this.getCommitOrder(expandedCommit.commitHash, expandedCommit.compareWithHash === null ? expandedCommit.commitHash : expandedCommit.compareWithHash);
						const id = expandedCommit.compareWithHash !== null ? commitOrder.from + '-' + commitOrder.to : expandedCommit.commitHash;
						sendMessage({
							command: 'startCodeReview',
							repo: this.currentRepo,
							id: id,
							commitHash: expandedCommit.commitHash,
							compareWithHash: expandedCommit.compareWithHash,
							files: getFilesInTree(expandedCommit.fileTree!, expandedCommit.fileChanges!),
							lastViewedFile: expandedCommit.lastViewedFile
						});
					}
				});
			}

			if (externalDiffPossible) {
				document.getElementById('cdvExternalDiff')!.addEventListener('click', () => {
					const expandedCommit = this.expandedCommit;
					if (expandedCommit === null || this.gitConfig === null || (this.gitConfig.diffTool === null && this.gitConfig.guiDiffTool === null)) return;
					const commitOrder = this.getCommitOrder(expandedCommit.commitHash, expandedCommit.compareWithHash === null ? expandedCommit.commitHash : expandedCommit.compareWithHash);
					runAction({
						command: 'openExternalDirDiff',
						repo: this.currentRepo,
						fromHash: commitOrder.from,
						toHash: commitOrder.to,
						isGui: this.gitConfig.guiDiffTool !== null
					}, localize('Opening External Directory Diff'));
				});
			}
		}
	}

	private hideCdvSummary(hide: boolean) {
		let btnIcon = document.getElementById('cdvSummaryToggleBtn')?.getElementsByTagName('svg')?.[0] ?? null;
		let cdvSummary = document.getElementById('cdvSummary');
		if (hide && !this.isCdvDocked()) {
			if (btnIcon) btnIcon.style.transform = 'rotate(90deg)';
			cdvSummary!.classList.add('hidden');
		} else {
			if (btnIcon) btnIcon.style.transform = 'rotate(-90deg)';
			cdvSummary!.classList.remove('hidden');
		}
		let elem = document.getElementById('cdv');
		if (elem !== null) this.setCdvHeight(elem, this.isCdvDocked());
	}

	private setCdvHeight(elem: HTMLElement, isDocked: boolean) {
		let height = this.gitRepos[this.currentRepo].cdvHeight, windowHeight = window.innerHeight;
		if (height > windowHeight - 40) {
			height = Math.max(windowHeight - 40, 100);
			if (height !== this.gitRepos[this.currentRepo].cdvHeight) {
				this.gitRepos[this.currentRepo].cdvHeight = height;
				this.saveRepoState();
			}
		}

		let heightPx = height + 'px';
		if (isDocked) {
			this.viewElem.style.bottom = heightPx;
			elem.style.height = heightPx;
			return;
		}
		let inlineElem = document.getElementById('cdvContentWrapper');
		if (!inlineElem) {
			elem.style.height = heightPx;
			return;
		}
		if (this.gitRepos[this.currentRepo].isCdvSummaryHidden) {
			inlineElem.style.height = heightPx;
			elem.style.height = '0px';
		} else {
			inlineElem.style.removeProperty('height');
			elem.style.height = heightPx;
		}
		this.renderGraph();
	}

	private setCdvDivider() {
		let percent = (this.gitRepos[this.currentRepo].cdvDivider * 100).toFixed(2) + '%';
		let summaryElem = document.getElementById('cdvSummary'), dividerElem = document.getElementById('cdvDivider'), filesElem = document.getElementById('cdvFiles');
		if (summaryElem !== null) summaryElem.style.width = percent;
		if (dividerElem !== null) dividerElem.style.left = percent;
		if (filesElem !== null) filesElem.style.left = percent;
	}

	private makeCdvResizable() {
		let prevY = -1;

		const processResizingCdvHeight: EventListener = (e) => {
			if (prevY < 0) return;
			let delta = (<MouseEvent>e).pageY - prevY, isDocked = this.isCdvDocked(), windowHeight = window.innerHeight;
			prevY = (<MouseEvent>e).pageY;
			let height = this.gitRepos[this.currentRepo].cdvHeight + (isDocked ? -delta : delta);
			if (height < 100) height = 100;
			else if (height > 600) height = 600;
			if (height > windowHeight - 40) height = Math.max(windowHeight - 40, 100);

			if (this.gitRepos[this.currentRepo].cdvHeight !== height) {
				this.gitRepos[this.currentRepo].cdvHeight = height;
				let elem = document.getElementById('cdv');
				if (elem !== null) this.setCdvHeight(elem, isDocked);
				if (!isDocked) this.renderGraph();
			}
		};
		const stopResizingCdvHeight: EventListener = (e) => {
			if (prevY < 0) return;
			processResizingCdvHeight(e);
			this.saveRepoState();
			prevY = -1;
			eventOverlay.remove();
		};

		addListenerToClass('cdvHeightResize', 'mousedown', (e) => {
			prevY = (<MouseEvent>e).pageY;
			eventOverlay.create('rowResize', processResizingCdvHeight, stopResizingCdvHeight);
		});
	}

	private makeCdvDividerDraggable() {
		let minX = -1, width = -1;

		const processDraggingCdvDivider: EventListener = (e) => {
			if (minX < 0) return;
			let percent = ((<MouseEvent>e).clientX - minX) / width;
			if (percent < 0.2) percent = 0.2;
			else if (percent > 0.8) percent = 0.8;

			if (this.gitRepos[this.currentRepo].cdvDivider !== percent) {
				this.gitRepos[this.currentRepo].cdvDivider = percent;
				this.setCdvDivider();
			}
		};
		const stopDraggingCdvDivider: EventListener = (e) => {
			if (minX < 0) return;
			processDraggingCdvDivider(e);
			this.saveRepoState();
			minX = -1;
			eventOverlay.remove();
		};

		document.getElementById('cdvDivider')!.addEventListener('mousedown', () => {
			const contentElem = document.getElementById('cdvContent');
			if (contentElem === null) return;

			const bounds = contentElem.getBoundingClientRect();
			minX = bounds.left;
			width = bounds.width;
			eventOverlay.create('colResize', processDraggingCdvDivider, stopDraggingCdvDivider);
		});
	}

	/**
	 * Updates the state of a file in the Commit Details View.
	 * @param file The file that was affected.
	 * @param fileElem The HTML Element of the file.
	 * @param isReviewed TRUE/FALSE => Set the files reviewed state accordingly, NULL => Don't update the files reviewed state.
	 * @param fileWasViewed Was the file viewed - if so, set it to be the last viewed file.
	 */
	private cdvUpdateFileState(file: GG.GitFileChange, fileElem: HTMLElement, isReviewed: boolean | null, fileWasViewed: boolean) {
		const expandedCommit = this.expandedCommit, filesElem = document.getElementById('cdvFilesView'), filePath = file.newFilePath;
		if (expandedCommit === null || expandedCommit.fileTree === null || filesElem === null) return;

		if (fileWasViewed) {
			expandedCommit.lastViewedFile = filePath;
			let lastViewedElem = document.getElementById('cdvLastFileViewed');
			if (lastViewedElem !== null) lastViewedElem.remove();
			lastViewedElem = document.createElement('span');
			lastViewedElem.id = 'cdvLastFileViewed';
			lastViewedElem.title = localize('Last File Viewed');
			lastViewedElem.innerHTML = SVG_ICONS.eyeOpen;
			insertBeforeFirstChildWithClass(lastViewedElem, fileElem, 'fileTreeFileAction');
		}

		if (expandedCommit.codeReview !== null) {
			if (isReviewed !== null) {
				if (isReviewed) {
					expandedCommit.codeReview.remainingFiles = expandedCommit.codeReview.remainingFiles.filter((path: string) => path !== filePath);
				} else {
					expandedCommit.codeReview.remainingFiles.push(filePath);
				}

				alterFileTreeFileReviewed(expandedCommit.fileTree, filePath, isReviewed);
				updateFileTreeHtmlFileReviewed(filesElem, expandedCommit.fileTree, filePath);
			}

			sendMessage({
				command: 'updateCodeReview',
				repo: this.currentRepo,
				id: expandedCommit.codeReview.id,
				remainingFiles: expandedCommit.codeReview.remainingFiles,
				lastViewedFile: expandedCommit.lastViewedFile
			});

			if (expandedCommit.codeReview.remainingFiles.length === 0) {
				expandedCommit.codeReview = null;
				this.renderCodeReviewBtn();
			}
		}

		this.saveState();
	}

	private isCdvDocked() {
		return this.config.commitDetailsView.location === GG.CommitDetailsViewLocation.DockedToBottom;
	}

	public isCdvOpen(commitHash: string, compareWithHash: string | null) {
		return this.expandedCommit !== null && this.expandedCommit.commitHash === commitHash && this.expandedCommit.compareWithHash === compareWithHash;
	}

	private getCommitOrder(hash1: string, hash2: string) {
		if (this.commitLookup[hash1] > this.commitLookup[hash2]) {
			return { from: hash1, to: hash2 };
		} else {
			return { from: hash2, to: hash1 };
		}
	}

	private getFileViewType() {
		return this.gitRepos[this.currentRepo].fileViewType === GG.FileViewType.Default
			? this.config.commitDetailsView.fileViewType
			: this.gitRepos[this.currentRepo].fileViewType;
	}

	private setFileViewType(type: GG.FileViewType) {
		this.gitRepos[this.currentRepo].fileViewType = type;
		this.saveRepoState();
	}

	private changeFileViewType(type: GG.FileViewType) {
		const expandedCommit = this.expandedCommit, filesElem = document.getElementById('cdvFilesView');
		if (expandedCommit === null || expandedCommit.fileTree === null || expandedCommit.fileChanges === null || filesElem === null) return;
		GitGraphView.closeCdvContextMenuIfOpen(expandedCommit);
		this.setFileViewType(type);
		const commitOrder = this.getCommitOrder(expandedCommit.commitHash, expandedCommit.compareWithHash === null ? expandedCommit.commitHash : expandedCommit.compareWithHash);
		filesElem.innerHTML = generateFileViewHtml(expandedCommit.fileTree, expandedCommit.fileChanges, expandedCommit.lastViewedFile, expandedCommit.contextMenuOpen.fileView, type, commitOrder.to === UNCOMMITTED);
		this.makeCdvFileViewInteractive();
		this.renderCdvFileViewTypeBtns();
	}

	private openFolders(open: boolean) {
		let expandedCommit = this.expandedCommit;
		if (expandedCommit === null || expandedCommit.fileTree === null) return;
		let folders = document.getElementsByClassName('fileTreeFolder');
		for (let i = 0; i < folders.length; i++) {
			let sourceElem = <HTMLElement>(folders[i]);
			let parent = sourceElem.parentElement!;
			if (open) {
				parent.classList.remove('closed');
				sourceElem.children[0].children[0].innerHTML = SVG_ICONS.openFolder;
				parent.children[1].classList.remove('hidden');
				alterFileTreeFolderOpen(expandedCommit.fileTree, decodeURIComponent(sourceElem.dataset.folderpath!), true);

			} else {
				parent.classList.add('closed');
				sourceElem.children[0].children[0].innerHTML = SVG_ICONS.closedFolder;
				parent.children[1].classList.add('hidden');
				alterFileTreeFolderOpen(expandedCommit.fileTree, decodeURIComponent(sourceElem.dataset.folderpath!), false);
			}
		}
		this.saveState();
	}

	private makeCdvFileViewInteractive() {
		const getFileElemOfEventTarget = (target: EventTarget) => <HTMLElement>(<Element>target).closest('.fileTreeFileRecord');
		const getFileOfFileElem = (fileChanges: ReadonlyArray<GG.GitFileChange>, fileElem: HTMLElement) => fileChanges[parseInt(fileElem.dataset.index!)];

		const getCommitHashForFile = (file: GG.GitFileChange, expandedCommit: ExpandedCommit) => {
			const commit = this.commits[this.commitLookup[expandedCommit.commitHash]];
			if (expandedCommit.compareWithHash !== null) {
				return this.getCommitOrder(expandedCommit.commitHash, expandedCommit.compareWithHash).to;
			} else if (commit.stash !== null && file.type === GG.GitFileStatus.Untracked) {
				return commit.stash.untrackedFilesHash!;
			} else {
				return expandedCommit.commitHash;
			}
		};

		const triggerViewFileDiff = (file: GG.GitFileChange, fileElem: HTMLElement) => {
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null) return;

			let commit = this.commits[this.commitLookup[expandedCommit.commitHash]], fromHash: string, toHash: string, fileStatus = file.type;
			let firstParentHash: string | undefined;
			if (expandedCommit.compareWithHash !== null) {
				// Commit Comparison
				const commitOrder = this.getCommitOrder(expandedCommit.commitHash, expandedCommit.compareWithHash);
				fromHash = commitOrder.from;
				toHash = commitOrder.to;
			} else if (commit.stash !== null) {
				// Stash Commit
				if (fileStatus === GG.GitFileStatus.Untracked) {
					fromHash = commit.stash.untrackedFilesHash!;
					toHash = commit.stash.untrackedFilesHash!;
					fileStatus = GG.GitFileStatus.Added;
				} else {
					fromHash = commit.stash.baseHash;
					toHash = expandedCommit.commitHash;
				}
			} else {
				// Single Commit
				fromHash = expandedCommit.commitHash;
				toHash = expandedCommit.commitHash;
				firstParentHash = expandedCommit.commitDetails?.parents[0];
			}

			this.cdvUpdateFileState(file, fileElem, true, true);
			sendMessage({
				command: 'viewDiff',
				repo: this.currentRepo,
				fromHash: fromHash,
				toHash: toHash,
				firstParentHash,
				oldFilePath: file.oldFilePath,
				newFilePath: file.newFilePath,
				type: fileStatus
			});
		};

		const triggerCopyFilePath = (file: GG.GitFileChange, absolute: boolean) => {
			sendMessage({ command: 'copyFilePath', repo: this.currentRepo, filePath: file.newFilePath, absolute: absolute });
		};

		const triggerResetFileToRevision = (file: GG.GitFileChange, fileElem: HTMLElement) => {
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null) return;

			const commitHash = getCommitHashForFile(file, expandedCommit);
			dialog.showConfirmation(`${localize('Are you sure you want to reset')} <b><i>` + escapeHtml(file.newFilePath) + `</i></b> ${localize('to it\'s state at commit')} <b><i>` + abbrevCommit(commitHash) + `</i></b>${localize('? Any uncommitted changes made to this file will be overwritten.')}`, localize('Yes, reset file'), () => {
				runAction({ command: 'resetFileToRevision', repo: this.currentRepo, commitHash: commitHash, filePath: file.newFilePath }, localize('Resetting file'));
			}, {
				type: TargetType.CommitDetailsView,
				hash: commitHash,
				elem: fileElem
			});
		};

		const triggerViewFileAtRevision = (file: GG.GitFileChange, fileElem: HTMLElement) => {
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null) return;

			this.cdvUpdateFileState(file, fileElem, true, true);
			sendMessage({ command: 'viewFileAtRevision', repo: this.currentRepo, hash: getCommitHashForFile(file, expandedCommit), filePath: file.newFilePath });
		};

		const triggerViewFileDiffWithWorkingFile = (file: GG.GitFileChange, fileElem: HTMLElement) => {
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null) return;

			this.cdvUpdateFileState(file, fileElem, null, true);
			sendMessage({ command: 'viewDiffWithWorkingFile', repo: this.currentRepo, hash: getCommitHashForFile(file, expandedCommit), filePath: file.newFilePath });
		};

		const triggerOpenFile = (file: GG.GitFileChange, fileElem: HTMLElement) => {
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null) return;

			this.cdvUpdateFileState(file, fileElem, true, true);
			sendMessage({ command: 'openFile', repo: this.currentRepo, hash: getCommitHashForFile(file, expandedCommit), filePath: file.newFilePath });
		};

		addListenerToClass('fileTreeFolder', 'click', (e) => {
			let expandedCommit = this.expandedCommit;
			if (expandedCommit === null || expandedCommit.fileTree === null || e.target === null) return;

			let sourceElem = <HTMLElement>(<Element>e.target).closest('.fileTreeFolder');
			let parent = sourceElem.parentElement!;
			parent.classList.toggle('closed');
			let isOpen = !parent.classList.contains('closed');
			parent.children[0].children[0].innerHTML = isOpen ? SVG_ICONS.openFolder : SVG_ICONS.closedFolder;
			parent.children[1].classList.toggle('hidden');
			alterFileTreeFolderOpen(expandedCommit.fileTree, decodeURIComponent(sourceElem.dataset.folderpath!), isOpen);
			this.saveState();
		});

		addListenerToClass('fileTreeRepo', 'click', (e) => {
			if (e.target === null) return;
			this.loadRepos(this.gitRepos, null, {
				repo: decodeURIComponent((<HTMLElement>(<Element>e.target).closest('.fileTreeRepo')).dataset.path!)
			});
		});

		addListenerToClass('fileTreeFile', 'click', (e) => {
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null || expandedCommit.fileChanges === null || e.target === null) return;

			const sourceElem = <HTMLElement>(<Element>e.target).closest('.fileTreeFile'), fileElem = getFileElemOfEventTarget(e.target);
			if (!sourceElem.classList.contains('gitDiffPossible')) return;
			triggerViewFileDiff(getFileOfFileElem(expandedCommit.fileChanges, fileElem), fileElem);
		});

		addListenerToClass('copyGitFile', 'click', (e) => {
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null || expandedCommit.fileChanges === null || e.target === null) return;

			const fileElem = getFileElemOfEventTarget(e.target);
			triggerCopyFilePath(getFileOfFileElem(expandedCommit.fileChanges, fileElem), true);
		});

		addListenerToClass('viewGitFileAtRevision', 'click', (e) => {
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null || expandedCommit.fileChanges === null || e.target === null) return;

			const fileElem = getFileElemOfEventTarget(e.target);
			triggerViewFileAtRevision(getFileOfFileElem(expandedCommit.fileChanges, fileElem), fileElem);
		});

		addListenerToClass('openGitFile', 'click', (e) => {
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null || expandedCommit.fileChanges === null || e.target === null) return;

			const fileElem = getFileElemOfEventTarget(e.target);
			triggerOpenFile(getFileOfFileElem(expandedCommit.fileChanges, fileElem), fileElem);
		});

		addListenerToClass('fileTreeFileRecord', 'contextmenu', (e: Event) => {
			handledEvent(e);
			const expandedCommit = this.expandedCommit;
			if (expandedCommit === null || expandedCommit.fileChanges === null || e.target === null) return;
			const fileElem = getFileElemOfEventTarget(e.target);
			const file = getFileOfFileElem(expandedCommit.fileChanges, fileElem);
			const commitOrder = this.getCommitOrder(expandedCommit.commitHash, expandedCommit.compareWithHash === null ? expandedCommit.commitHash : expandedCommit.compareWithHash);
			const isUncommitted = commitOrder.to === UNCOMMITTED;

			GitGraphView.closeCdvContextMenuIfOpen(expandedCommit);
			expandedCommit.contextMenuOpen.fileView = parseInt(fileElem.dataset.index!);

			const target: ContextMenuTarget & CommitTarget = {
				type: TargetType.CommitDetailsView,
				hash: expandedCommit.commitHash,
				index: this.commitLookup[expandedCommit.commitHash],
				elem: fileElem
			};
			const diffPossible = file.type === GG.GitFileStatus.Untracked || (file.additions !== null && file.deletions !== null);
			const fileExistsAtThisRevision = file.type !== GG.GitFileStatus.Deleted && !isUncommitted;
			const fileExistsAtThisRevisionAndDiffPossible = fileExistsAtThisRevision && diffPossible;
			const codeReviewInProgressAndNotReviewed = expandedCommit.codeReview !== null && expandedCommit.codeReview.remainingFiles.includes(file.newFilePath);
			const visibility = this.config.contextMenuActionsVisibility.commitDetailsViewFile;

			contextMenu.show([
				[
					{
						title: localize('View File History'),
						visible: file.type !== GG.GitFileStatus.Untracked,
						onClick: () => {
							this.findWidget.close();
							this.historyWidget.fileHistory(file.newFilePath, isUncommitted ? 'HEAD' : getCommitHashForFile(file, expandedCommit));
						}
					}, {
						title: localize('View Diff'),
						visible: visibility.viewDiff && diffPossible,
						onClick: () => triggerViewFileDiff(file, fileElem)
					},
					{
						title: localize('View File at this Revision'),
						visible: visibility.viewFileAtThisRevision && fileExistsAtThisRevisionAndDiffPossible,
						onClick: () => triggerViewFileAtRevision(file, fileElem)
					},
					{
						title: localize('View Diff with Working File'),
						visible: visibility.viewDiffWithWorkingFile && fileExistsAtThisRevisionAndDiffPossible,
						onClick: () => triggerViewFileDiffWithWorkingFile(file, fileElem)
					},
					{
						title: localize('Open File'),
						visible: visibility.openFile && file.type !== GG.GitFileStatus.Deleted,
						onClick: () => triggerOpenFile(file, fileElem)
					}
				],
				[
					{
						title: localize('Mark as Reviewed'),
						visible: visibility.markAsReviewed && codeReviewInProgressAndNotReviewed,
						onClick: () => this.cdvUpdateFileState(file, fileElem, true, false)
					},
					{
						title: localize('Mark as Not Reviewed'),
						visible: visibility.markAsNotReviewed && expandedCommit.codeReview !== null && !codeReviewInProgressAndNotReviewed,
						onClick: () => this.cdvUpdateFileState(file, fileElem, false, false)
					}
				],
				[
					{
						title: localize('Reset File to this Revision') + ELLIPSIS,
						visible: visibility.resetFileToThisRevision && fileExistsAtThisRevision && expandedCommit.compareWithHash === null,
						onClick: () => triggerResetFileToRevision(file, fileElem)
					}
				],
				[
					{
						title: localize('Copy Absolute File Path to Clipboard'),
						visible: visibility.copyAbsoluteFilePath,
						onClick: () => triggerCopyFilePath(file, true)
					},
					{
						title: localize('Copy Relative File Path to Clipboard'),
						visible: visibility.copyRelativeFilePath,
						onClick: () => triggerCopyFilePath(file, false)
					}
				]
			], false, target, <MouseEvent>e, this.isCdvDocked() ? document.body : this.viewElem, () => {
				expandedCommit.contextMenuOpen.fileView = -1;
			});
		});
	}

	private renderCdvFileViewTypeBtns() {
		if (this.expandedCommit === null) return;
		let treeBtnElem = document.getElementById('cdvFileViewTypeTree'), listBtnElem = document.getElementById('cdvFileViewTypeList');
		if (treeBtnElem === null || listBtnElem === null) return;

		let listView = this.getFileViewType() === GG.FileViewType.List;
		alterClass(treeBtnElem, CLASS_ACTIVE, !listView);
		alterClass(listBtnElem, CLASS_ACTIVE, listView);
		setFolderBtns();
		function setFolderBtns() {
			let btns = document.getElementsByClassName('cdvFolderBtn');
			for (let i = 0; i < btns.length; i++) {
				if (listView)
					btns[i].classList.add('hidden');
				else
					btns[i].classList.remove('hidden');
			}
		}
	}

	private renderCdvExternalDiffBtn() {
		if (this.expandedCommit === null) return;
		const externalDiffBtnElem = document.getElementById('cdvExternalDiff');
		if (externalDiffBtnElem === null) return;

		alterClass(externalDiffBtnElem, CLASS_ENABLED, this.gitConfig !== null && (this.gitConfig.diffTool !== null || this.gitConfig.guiDiffTool !== null));
		const toolName = this.gitConfig !== null
			? this.gitConfig.guiDiffTool !== null
				? this.gitConfig.guiDiffTool
				: this.gitConfig.diffTool
			: null;
		externalDiffBtnElem.title = localize('Open External Directory Diff') + (toolName !== null ? ' with "' + toolName + '"' : '');
	}

	private static closeCdvContextMenuIfOpen(expandedCommit: ExpandedCommit) {
		if (expandedCommit.contextMenuOpen.summary || expandedCommit.contextMenuOpen.fileView > -1) {
			expandedCommit.contextMenuOpen.summary = false;
			expandedCommit.contextMenuOpen.fileView = -1;
			contextMenu.close();
		}
	}


	/* Code Review */

	public startCodeReview(commitHash: string, compareWithHash: string | null, codeReview: GG.CodeReview) {
		if (this.expandedCommit === null || this.expandedCommit.commitHash !== commitHash || this.expandedCommit.compareWithHash !== compareWithHash) return;
		this.saveAndRenderCodeReview(codeReview);
	}

	public endCodeReview() {
		if (this.expandedCommit === null || this.expandedCommit.codeReview === null) return;
		this.saveAndRenderCodeReview(null);
	}

	private saveAndRenderCodeReview(codeReview: GG.CodeReview | null) {
		let filesElem = document.getElementById('cdvFilesView');
		if (this.expandedCommit === null || this.expandedCommit.fileTree === null || filesElem === null) return;

		this.expandedCommit.codeReview = codeReview;
		setFileTreeReviewed(this.expandedCommit.fileTree, codeReview === null);
		this.saveState();
		this.renderCodeReviewBtn();
		updateFileTreeHtml(filesElem, this.expandedCommit.fileTree);
	}

	private renderCodeReviewBtn() {
		if (this.expandedCommit === null) return;
		let btnElem = document.getElementById('cdvCodeReview');
		if (btnElem === null) return;

		let active = this.expandedCommit.codeReview !== null;
		alterClass(btnElem, CLASS_ACTIVE, active);
		btnElem.title = (active ? localize('End') : localize('Start')) + ` ${localize('Code Review')}`;
	}
}


/* Main */

const contextMenu = new ContextMenu(), dialog = new Dialog(), eventOverlay = new EventOverlay();
let loaded = false;

window.addEventListener('load', () => {
	if (loaded) return;
	loaded = true;

	TextFormatter.registerCustomEmojiMappings(initialState.config.customEmojiShortcodeMappings);

	const viewElem = document.getElementById('view');
	if (viewElem === null) return;

	// A non-retained Webview can be recreated without a close event from the previous dialog.
	sendMessage({ command: 'dialogState', open: false });
	const gitGraph = new GitGraphView(viewElem, VSCODE_API.getState());
	const imageResizer = new ImageResizer();

	/* Command Processing */
	window.addEventListener('message', event => {
		const msg: GG.ResponseMessage = event.data;
		switch (msg.command) {
			case 'addRemote':
				refreshOrDisplayError(msg.error, localize('Unable to Add Remote'), true);
				break;
			case 'addTag':
				if (msg.pushToRemote !== null && msg.errors.length === 2 && msg.errors[0] === null && isExtensionErrorInfo(msg.errors[1], GG.ErrorInfoExtensionPrefix.PushTagCommitNotOnRemote)) {
					gitGraph.refresh(false);
					handleResponsePushTagCommitNotOnRemote(msg.repo, msg.tagName, [msg.pushToRemote], msg.commitHash, msg.errors[1]!);
				} else {
					refreshAndDisplayErrors(msg.errors, localize('Unable to Add Tag'));
				}
				break;
			case 'applyStash':
				refreshOrDisplayError(msg.error, localize('Unable to Apply Stash'));
				break;
			case 'branchFromStash':
				refreshOrDisplayError(msg.error, localize('Unable to Create Branch from Stash'));
				break;
			case 'checkoutBranch':
				refreshAndDisplayErrors(msg.errors, localize('Unable to Checkout Branch') + (msg.pullAfterwards !== null ? localize(' & Pull Changes') : ''));
				break;
			case 'checkoutCommit':
				refreshOrDisplayError(msg.error, localize('Unable to Checkout Commit'));
				break;
			case 'cherrypickCommit':
				refreshAndDisplayErrors(msg.errors, localize('Unable to Cherry Pick Commit'));
				break;
			case 'cleanUntrackedFiles':
				refreshOrDisplayError(msg.error, localize('Unable to Clean Untracked Files'));
				break;
			case 'commitDetails':
				if (msg.commitDetails !== null) {
					gitGraph.showCommitDetails(msg.commitDetails, gitGraph.createFileTree(msg.commitDetails.fileChanges, msg.codeReview), msg.avatar, msg.codeReview, msg.codeReview !== null ? msg.codeReview.lastViewedFile : null, msg.refresh);
				} else {
					gitGraph.closeCommitDetails(true);
					dialog.showError(localize('Unable to load Commit Details'), msg.error, null, null);
				}
				break;
			case 'compareCommits':
				if (msg.error === null) {
					gitGraph.showCommitComparison(msg.commitHash, msg.compareWithHash, msg.fileChanges, gitGraph.createFileTree(msg.fileChanges, msg.codeReview), msg.codeReview, msg.codeReview !== null ? msg.codeReview.lastViewedFile : null, msg.refresh);
				} else {
					gitGraph.closeCommitComparison(true);
					dialog.showError(localize('Unable to load Commit Comparison'), msg.error, null, null);
				}
				break;
			case 'copyFilePath':
				finishOrDisplayError(msg.error, localize('Unable to Copy File Path to Clipboard'));
				break;
			case 'copyToClipboard':
				finishOrDisplayError(msg.error, localize('Unable to Copy {0} to Clipboard', clipboardItemName(msg.type)));
				break;
			case 'createArchive':
				finishOrDisplayError(msg.error, localize('Unable to Create Archive'), true);
				break;
			case 'createBranch':
				refreshAndDisplayErrors(msg.errors, localize('Unable to Create Branch'));
				break;
			case 'createPullRequest':
				finishOrDisplayErrors(msg.errors, localize('Unable to Create Pull Request'), () => {
					if (msg.push) {
						gitGraph.refresh(false);
					}
				}, true);
				break;
			case 'deleteBranch':
				handleResponseDeleteBranch(msg);
				break;
			case 'deleteRemote':
				refreshOrDisplayError(msg.error, localize('Unable to Delete Remote'), true);
				break;
			case 'deleteRemoteBranch':
				refreshOrDisplayError(msg.error, localize('Unable to Delete Remote Branch'));
				break;
			case 'deleteTag':
				refreshOrDisplayError(msg.error, localize('Unable to Delete Tag'));
				break;
			case 'deleteUserDetails':
				finishOrDisplayErrors(msg.errors, localize('Unable to Remove Git User Details'), () => gitGraph.requestLoadConfig(), true);
				break;
			case 'dropCommit':
				refreshOrDisplayError(msg.error, localize('Unable to Drop Commit'));
				break;
			case 'dropCommits':
				refreshOrDisplayError(msg.error, localize('Unable to Drop Commits'));
				break;
			case 'editCommitMessage':
				refreshOrDisplayError(msg.error, localize('Unable to Edit Commit Message'));
				break;
			case 'dropStash':
				refreshOrDisplayError(msg.error, localize('Unable to Drop Stash'));
				break;
			case 'editRemote':
				refreshOrDisplayError(msg.error, localize('Unable to Save Changes to Remote'), true);
				break;
			case 'editUserDetails':
				finishOrDisplayErrors(msg.errors, localize('Unable to Save Git User Details'), () => gitGraph.requestLoadConfig(), true);
				break;
			case 'exportRepoConfig':
				refreshOrDisplayError(msg.error, localize('Unable to Export Repository Configuration'));
				break;
			case 'fetch':
				refreshOrDisplayError(msg.error, localize('Unable to Fetch from Remote(s)'));
				break;
			case 'fetchAvatar':
				imageResizer.resize(msg.image, (resizedImage) => {
					gitGraph.loadAvatar(msg.email, resizedImage);
				});
				break;
			case 'fetchIntoLocalBranch':
				refreshOrDisplayError(msg.error, localize('Unable to Fetch into Local Branch'));
				break;
			case 'loadPaths':
				gitGraph.pathSuggestions.receive(msg);
				break;
			case 'findCommits':
				gitGraph.findWidget.receive(msg);
				break;
			case 'searchHistory':
				gitGraph.historyWidget.receive(msg);
				break;
			case 'loadCommits':
				gitGraph.processLoadCommitsResponse(msg);
				break;
			case 'loadConfig':
				gitGraph.processLoadConfig(msg);
				break;
			case 'loadRepoInfo':
				gitGraph.processLoadRepoInfoResponse(msg);
				break;
			case 'loadRepos':
				gitGraph.loadRepos(msg.repos, msg.lastActiveRepo, msg.loadViewTo, msg.workspaceFolderPaths);
				break;
			case 'merge':
				refreshOrDisplayError(msg.error, localize('Unable to Merge ') + localize(msg.actionOn));
				break;
			case 'openExtensionSettings':
				finishOrDisplayError(msg.error, localize('Unable to Open Extension Settings'));
				break;
			case 'openExternalDirDiff':
				finishOrDisplayError(msg.error, localize('Unable to Open External Directory Diff'), true);
				break;
			case 'openExternalUrl':
				finishOrDisplayError(msg.error, localize('Unable to Open External URL'));
				break;
			case 'openFile':
				finishOrDisplayError(msg.error, localize('Unable to Open File'));
				break;
			case 'openTerminal':
				finishOrDisplayError(msg.error, localize('Unable to Open Terminal'), true);
				break;
			case 'popStash':
				refreshOrDisplayError(msg.error, localize('Unable to Pop Stash'));
				break;
			case 'pruneRemote':
				refreshOrDisplayError(msg.error, localize('Unable to Prune Remote'));
				break;
			case 'pullBranch':
				refreshOrDisplayError(msg.error, localize('Unable to Pull Branch'));
				break;
			case 'pushBranch':
				refreshAndDisplayErrors(msg.errors, localize('Unable to Push Branch'), msg.willUpdateBranchConfig);
				break;
			case 'pushStash':
				refreshOrDisplayError(msg.error, localize('Unable to Stash Uncommitted Changes'));
				break;
			case 'pushTag':
				if (msg.errors.length === 1 && isExtensionErrorInfo(msg.errors[0], GG.ErrorInfoExtensionPrefix.PushTagCommitNotOnRemote)) {
					handleResponsePushTagCommitNotOnRemote(msg.repo, msg.tagName, msg.remotes, msg.commitHash, msg.errors[0]!);
				} else {
					refreshAndDisplayErrors(msg.errors, localize('Unable to Push Tag'));
				}
				break;
			case 'rebase':
				if (msg.error === null) {
					if (msg.interactive) {
						dialog.closeActionRunning();
					} else {
						gitGraph.refresh(false);
					}
				} else {
					dialog.showError(localize('Unable to Rebase current branch on ') + localize(msg.actionOn), msg.error, null, null);
				}
				break;
			case 'getRebaseTodoList':
				if (msg.error === null && msg.items !== null) {
					gitGraph.showRebaseTodoEditor(msg.items);
				} else {
					dialog.showError(localize('Unable to get Rebase Todo List'), msg.error, null, null);
				}
				break;
			case 'rebaseInteractive':
				if (msg.error === null) {
					gitGraph.refresh(false);
				} else {
					dialog.showError(localize('Interactive Rebase'), msg.error, null, null);
				}
				break;
			case 'refresh':
				gitGraph.refresh(false);
				break;
			case 'renameBranch':
				refreshOrDisplayError(msg.error, localize('Unable to Rename Branch'));
				break;
			case 'resetFileToRevision':
				refreshOrDisplayError(msg.error, localize('Unable to Reset File to Revision'));
				break;
			case 'resetToCommit':
				refreshOrDisplayError(msg.error, localize('Unable to Reset to Commit'));
				break;
			case 'revertCommit':
				refreshOrDisplayError(msg.error, localize('Unable to Revert Commit'));
				break;
			case 'undoLastCommit':
				refreshOrDisplayError(msg.error, localize('Unable to Reset Last Commit'));
				break;
			case 'squashCommits':
				refreshOrDisplayError(msg.error, localize('Unable to Squash Commits'));
				break;
			case 'setGlobalViewState':
				finishOrDisplayError(msg.error, localize('Unable to save the Global View State'));
				break;
			case 'setWorkspaceViewState':
				finishOrDisplayError(msg.error, localize('Unable to save the Workspace View State'));
				break;
			case 'startCodeReview':
				if (msg.error === null) {
					gitGraph.startCodeReview(msg.commitHash, msg.compareWithHash, msg.codeReview);
				} else {
					dialog.showError(localize('Unable to Start Code Review'), msg.error, null, null);
				}
				break;
			case 'tagDetails':
				if (msg.details !== null) {
					gitGraph.renderTagDetails(msg.tagName, msg.commitHash, msg.details);
				} else {
					dialog.showError(localize('Unable to retrieve Tag Details'), msg.error, null, null);
				}
				break;
			case 'updateCodeReview':
				if (msg.error !== null) {
					dialog.showError(localize('Unable to update Code Review'), msg.error, null, null);
				}
				break;
			case 'viewDiff':
				finishOrDisplayError(msg.error, localize('Unable to View Diff'));
				break;
			case 'viewDiffWithWorkingFile':
				finishOrDisplayError(msg.error, localize('Unable to View Diff with Working File'));
				break;
			case 'viewFileAtRevision':
				finishOrDisplayError(msg.error, localize('Unable to View File at Revision'));
				break;
			case 'viewScm':
				finishOrDisplayError(msg.error, localize('Unable to open the Source Control View'));
				break;
		}
	});

	function handleResponseDeleteBranch(msg: GG.ResponseDeleteBranch) {
		if (msg.errors.length > 0 && msg.errors[0] !== null && msg.errors[0].includes('git branch -D')) {
			dialog.showConfirmation(localize('The branch <b><i>{0}</i></b> is not fully merged. Would you like to force delete it?', escapeHtml(msg.branchName)), localize('Yes, force delete branch'), () => {
				runAction({ command: 'deleteBranch', repo: msg.repo, branchName: msg.branchName, forceDelete: true, deleteOnRemotes: msg.deleteOnRemotes }, localize('Deleting Branch'));
			}, { type: TargetType.Repo });
		} else {
			refreshAndDisplayErrors(msg.errors, localize('Unable to Delete Branch'));
		}
	}

	function handleResponsePushTagCommitNotOnRemote(repo: string, tagName: string, remotes: string[], commitHash: string, error: string) {
		const remotesNotContainingCommit: string[] = parseExtensionErrorInfo(error, GG.ErrorInfoExtensionPrefix.PushTagCommitNotOnRemote);

		const remoteList = (names: string[]) => formatCommaSeparatedList(names.map((name) => '<b><i>' + escapeHtml(name) + '</i></b>'));
		const warning = localizePlural(remotesNotContainingCommit.length, 'Warning: Commit is not on Remote', 'Warning: Commit is not on Remotes');
		const reason = localizePlural(remotesNotContainingCommit.length, 'The tag <b><i>{0}</i></b> is on a commit that isn\'t on any known branch on the remote {1}.', 'The tag <b><i>{0}</i></b> is on a commit that isn\'t on any known branch on the remotes {1}.', escapeHtml(tagName), remoteList(remotesNotContainingCommit));
		const question = localizePlural(remotes.length, 'Would you like to proceed to push the tag to the remote {0} anyway?', 'Would you like to proceed to push the tag to the remotes {0} anyway?', remoteList(remotes));
		const html = '<span class="dialogAlert">' + SVG_ICONS.alert + warning + ' </span><br>' +
			'<span class="messageContent">' +
			'<p style="margin:0 0 6px 0;">' + reason + '</p>' +
			'<p style="margin:0;">' + question + '</p>' +
			'</span>';

		dialog.showForm(html, [{ type: DialogInputType.Checkbox, name: localize('Always Proceed'), value: false }], localize('Proceed to Push'), (values) => {
			if (<boolean>values[0]) {
				updateGlobalViewState('pushTagSkipRemoteCheck', true);
			}
			runAction({
				command: 'pushTag',
				repo: repo,
				tagName: tagName,
				remotes: remotes,
				commitHash: commitHash,
				skipRemoteCheck: true
			}, localize('Pushing Tag'));
		}, { type: TargetType.Repo }, localize('Cancel'), null, true);
	}

	function refreshOrDisplayError(error: GG.ErrorInfo, errorMessage: string, configChanges: boolean = false) {
		if (error === null) {
			gitGraph.refresh(false, configChanges);
		} else {
			dialog.showError(errorMessage, error, null, null);
		}
	}

	function refreshAndDisplayErrors(errors: GG.ErrorInfo[], errorMessage: string, configChanges: boolean = false) {
		const reducedErrors = reduceErrorInfos(errors);
		if (reducedErrors.error !== null) {
			dialog.showError(errorMessage, reducedErrors.error, null, null);
		}
		if (reducedErrors.partialOrCompleteSuccess) {
			gitGraph.refresh(false, configChanges);
		} else if (configChanges) {
			gitGraph.requestLoadConfig();
		}
	}

	function finishOrDisplayError(error: GG.ErrorInfo, errorMessage: string, dismissActionRunning: boolean = false) {
		if (error !== null) {
			dialog.showError(errorMessage, error, null, null);
		} else if (dismissActionRunning) {
			dialog.closeActionRunning();
		}
	}

	function finishOrDisplayErrors(errors: GG.ErrorInfo[], errorMessage: string, partialOrCompleteSuccessCallback: () => void, dismissActionRunning: boolean = false) {
		const reducedErrors = reduceErrorInfos(errors);
		finishOrDisplayError(reducedErrors.error, errorMessage, dismissActionRunning);
		if (reducedErrors.partialOrCompleteSuccess) {
			partialOrCompleteSuccessCallback();
		}
	}

	function reduceErrorInfos(errors: GG.ErrorInfo[]) {
		let error: GG.ErrorInfo = null, partialOrCompleteSuccess = false;
		for (let i = 0; i < errors.length; i++) {
			if (errors[i] !== null) {
				error = error !== null ? error + '\n\n' + errors[i] : errors[i];
			} else {
				partialOrCompleteSuccess = true;
			}
		}

		return {
			error: error,
			partialOrCompleteSuccess: partialOrCompleteSuccess
		};
	}

	/**
	 * Checks whether the given ErrorInfo has an ErrorInfoExtensionPrefix.
	 * @param error The ErrorInfo to check.
	 * @param prefix The ErrorInfoExtensionPrefix to test.
	 * @returns TRUE => ErrorInfo has the ErrorInfoExtensionPrefix, FALSE => ErrorInfo doesn\'t have the ErrorInfoExtensionPrefix
	 */
	function isExtensionErrorInfo(error: GG.ErrorInfo, prefix: GG.ErrorInfoExtensionPrefix) {
		return error !== null && error.startsWith(prefix);
	}

	/**
	 * Parses the JSON data from an ErrorInfo prefixed by the provided ErrorInfoExtensionPrefix.
	 * @param error The ErrorInfo to parse.
	 * @param prefix The ErrorInfoExtensionPrefix used by `error`.
	 * @returns The parsed JSON data.
	 */
	function parseExtensionErrorInfo(error: string, prefix: GG.ErrorInfoExtensionPrefix) {
		return JSON.parse(error.substring(prefix.length));
	}
});


/* File Tree Methods (for the Commit Details & Comparison Views) */

function generateFileViewHtml(folder: FileTreeFolder, gitFiles: ReadonlyArray<GG.GitFileChange>, lastViewedFile: string | null, fileContextMenuOpen: number, type: GG.FileViewType, isUncommitted: boolean) {
	return type === GG.FileViewType.List
		? generateFileListHtml(folder, gitFiles, lastViewedFile, fileContextMenuOpen, isUncommitted)
		: generateFileTreeHtml(folder, gitFiles, lastViewedFile, fileContextMenuOpen, isUncommitted, true);
}

function generateFileTreeHtml(folder: FileTreeFolder, gitFiles: ReadonlyArray<GG.GitFileChange>, lastViewedFile: string | null, fileContextMenuOpen: number, isUncommitted: boolean, topLevelFolder: boolean): string {
	const curFolderInfo = topLevelFolder || !initialState.config.commitDetailsView.fileTreeCompactFolders
		? { folder: folder, name: folder.name, pathSeg: folder.name }
		: getCurrentFolderInfo(folder, folder.name, folder.name);

	const children = sortFolderKeys(curFolderInfo.folder).map((key) => {
		const cur = curFolderInfo.folder.contents[key];
		return cur.type === 'folder'
			? generateFileTreeHtml(cur, gitFiles, lastViewedFile, fileContextMenuOpen, isUncommitted, false)
			: generateFileTreeLeafHtml(cur.name, cur, gitFiles, lastViewedFile, fileContextMenuOpen, isUncommitted);
	});

	return (topLevelFolder ? '' : '<li' + (curFolderInfo.folder.open ? '' : ' class="closed"') + ' data-pathseg="' + encodeURIComponent(curFolderInfo.pathSeg) + '"><span class="fileTreeFolder' + (curFolderInfo.folder.reviewed ? '' : ' pendingReview') + '" title="./' + escapeHtml(curFolderInfo.folder.folderPath) + '" data-folderpath="' + encodeURIComponent(curFolderInfo.folder.folderPath) + '"><span class="fileTreeFolderIcon">' + (curFolderInfo.folder.open ? SVG_ICONS.openFolder : SVG_ICONS.closedFolder) + '</span><span class="gitFolderName">' + escapeHtml(curFolderInfo.name) + '</span></span>') +
		'<ul class="fileTreeFolderContents' + (curFolderInfo.folder.open ? '' : ' hidden') + '">' + children.join('') + '</ul>' +
		(topLevelFolder ? '' : '</li>');
}

function getCurrentFolderInfo(folder: FileTreeFolder, name: string, pathSeg: string): { folder: FileTreeFolder, name: string, pathSeg: string } {
	const keys = Object.keys(folder.contents);
	let child: FileTreeNode;
	return keys.length === 1 && (child = folder.contents[keys[0]]).type === 'folder'
		? getCurrentFolderInfo(<FileTreeFolder>child, name + ' / ' + child.name, pathSeg + '/' + child.name)
		: { folder: folder, name: name, pathSeg: pathSeg };
}

function generateFileListHtml(folder: FileTreeFolder, gitFiles: ReadonlyArray<GG.GitFileChange>, lastViewedFile: string | null, fileContextMenuOpen: number, isUncommitted: boolean) {
	const sortLeaves = (folder: FileTreeFolder, folderPath: string) => {
		let keys = sortFolderKeys(folder);
		let items: { relPath: string, leaf: FileTreeLeaf }[] = [];
		for (let i = 0; i < keys.length; i++) {
			let cur = folder.contents[keys[i]];
			let relPath = (folderPath !== '' ? folderPath + '/' : '') + cur.name;
			if (cur.type === 'folder') {
				items = items.concat(sortLeaves(cur, relPath));
			} else {
				items.push({ relPath: relPath, leaf: cur });
			}
		}
		return items;
	};
	let sortedLeaves = sortLeaves(folder, '');
	let html = '';
	for (let i = 0; i < sortedLeaves.length; i++) {
		html += generateFileTreeLeafHtml(sortedLeaves[i].relPath, sortedLeaves[i].leaf, gitFiles, lastViewedFile, fileContextMenuOpen, isUncommitted);
	}
	return '<ul class="fileTreeFolderContents">' + html + '</ul>';
}

function generateFileTreeLeafHtml(name: string, leaf: FileTreeLeaf, gitFiles: ReadonlyArray<GG.GitFileChange>, lastViewedFile: string | null, fileContextMenuOpen: number, isUncommitted: boolean) {
	let encodedName = encodeURIComponent(name), escapedName = escapeHtml(name);
	if (leaf.type === 'file') {
		const fileTreeFile = gitFiles[leaf.index];
		const textFile = fileTreeFile.additions !== null && fileTreeFile.deletions !== null;
		const diffPossible = fileTreeFile.type === GG.GitFileStatus.Untracked || textFile;
		const changeTypeMessage = localize(GIT_FILE_CHANGE_TYPES[fileTreeFile.type]) + (fileTreeFile.type === GG.GitFileStatus.Renamed ? ' (' + escapeHtml(fileTreeFile.oldFilePath) + ' → ' + escapeHtml(fileTreeFile.newFilePath) + ')' : '');
		return '<li data-pathseg="' + encodedName + '"><span class="fileTreeFileRecord' + (leaf.index === fileContextMenuOpen ? ' ' + CLASS_CONTEXT_MENU_ACTIVE : '') + '" data-index="' + leaf.index + '"><span class="fileTreeFile' + (diffPossible ? ' gitDiffPossible' : '') + (leaf.reviewed ? '' : ' ' + CLASS_PENDING_REVIEW) + '" title="' + (diffPossible ? localize('Click to View Diff') : localize('Unable to View Diff') + (fileTreeFile.type !== GG.GitFileStatus.Deleted ? ` ${localize('(this is a binary file)')}` : '')) + ' • ' + changeTypeMessage + '"><span class="fileTreeFileIcon">' + SVG_ICONS.file + '</span><span class="gitFileName ' + fileTreeFile.type + '">' + escapedName + '</span></span>' +
			(initialState.config.enhancedAccessibility ? '<span class="fileTreeFileType" title="' + changeTypeMessage + '">' + fileTreeFile.type + '</span>' : '') +
			(fileTreeFile.type !== GG.GitFileStatus.Added && fileTreeFile.type !== GG.GitFileStatus.Untracked && fileTreeFile.type !== GG.GitFileStatus.Deleted && textFile ? '<span class="fileTreeFileAddDel">(<span class="fileTreeFileAdd" title="' + fileTreeFile.additions + ' addition' + (fileTreeFile.additions !== 1 ? 's' : '') + '">+' + fileTreeFile.additions + '</span>|<span class="fileTreeFileDel" title="' + fileTreeFile.deletions + ' deletion' + (fileTreeFile.deletions !== 1 ? 's' : '') + '">-' + fileTreeFile.deletions + '</span>)</span>' : '') +
			(fileTreeFile.newFilePath === lastViewedFile ? `<span id="cdvLastFileViewed" title="${localize('Last File Viewed')}">` + SVG_ICONS.eyeOpen + '</span>' : '') +
			`<span class="copyGitFile fileTreeFileAction" title="${localize('Copy Absolute File Path to Clipboard')}">` + SVG_ICONS.copy + '</span>' +
			(fileTreeFile.type !== GG.GitFileStatus.Deleted
				? (diffPossible && !isUncommitted ? `<span class="viewGitFileAtRevision fileTreeFileAction" title="${localize('View File at this Revision')}">` + SVG_ICONS.commit + '</span>' : '') +
				`<span class="openGitFile fileTreeFileAction" title="${localize('Open File')}">` + SVG_ICONS.openFile + '</span>'
				: ''
			) + '</span></li>';
	} else {
		return '<li data-pathseg="' + encodedName + '"><span class="fileTreeRepo" data-path="' + encodeURIComponent(leaf.path) + `" title="${localize('Click to View Repository')}"><span class="fileTreeRepoIcon">` + SVG_ICONS.closedFolder + '</span>' + escapedName + '</span></li>';
	}
}

function alterFileTreeFolderOpen(folder: FileTreeFolder, folderPath: string, open: boolean) {
	let path = folderPath.split('/'), i, cur = folder;
	for (i = 0; i < path.length; i++) {
		if (typeof cur.contents[path[i]] !== 'undefined') {
			cur = <FileTreeFolder>cur.contents[path[i]];
			if (i === path.length - 1) cur.open = open;
		} else {
			return;
		}
	}
}

function alterFileTreeFileReviewed(folder: FileTreeFolder, filePath: string, reviewed: boolean) {
	let path = filePath.split('/'), i, cur = folder, folders = [folder];
	for (i = 0; i < path.length; i++) {
		if (typeof cur.contents[path[i]] !== 'undefined') {
			if (i < path.length - 1) {
				cur = <FileTreeFolder>cur.contents[path[i]];
				folders.push(cur);
			} else {
				(<FileTreeFile>cur.contents[path[i]]).reviewed = reviewed;
			}
		} else {
			break;
		}
	}

	// Recalculate whether each of the folders leading to the file are now reviewed (deepest first).
	for (i = folders.length - 1; i >= 0; i--) {
		let keys = Object.keys(folders[i].contents), entireFolderReviewed = true;
		for (let j = 0; j < keys.length; j++) {
			let cur = folders[i].contents[keys[j]];
			if ((cur.type === 'folder' || cur.type === 'file') && !cur.reviewed) {
				entireFolderReviewed = false;
				break;
			}
		}
		folders[i].reviewed = entireFolderReviewed;
	}
}

function setFileTreeReviewed(folder: FileTreeFolder, reviewed: boolean) {
	folder.reviewed = reviewed;
	let keys = Object.keys(folder.contents);
	for (let i = 0; i < keys.length; i++) {
		let cur = folder.contents[keys[i]];
		if (cur.type === 'folder') {
			setFileTreeReviewed(cur, reviewed);
		} else if (cur.type === 'file') {
			cur.reviewed = reviewed;
		}
	}
}

function calcFileTreeFoldersReviewed(folder: FileTreeFolder) {
	const calc = (folder: FileTreeFolder) => {
		let reviewed = true;
		let keys = Object.keys(folder.contents);
		for (let i = 0; i < keys.length; i++) {
			let cur = folder.contents[keys[i]];
			if ((cur.type === 'folder' && !calc(cur)) || (cur.type === 'file' && !cur.reviewed)) reviewed = false;
		}
		folder.reviewed = reviewed;
		return reviewed;
	};
	calc(folder);
}

function updateFileTreeHtml(elem: HTMLElement, folder: FileTreeFolder) {
	let ul = getChildUl(elem);
	if (ul === null) return;

	for (let i = 0; i < ul.children.length; i++) {
		let li = <HTMLLIElement>ul.children[i];
		let pathSeg = decodeURIComponent(li.dataset.pathseg!);
		let child = getChildByPathSegment(folder, pathSeg);
		if (child.type === 'folder') {
			alterClass(<HTMLSpanElement>li.children[0], CLASS_PENDING_REVIEW, !child.reviewed);
			updateFileTreeHtml(li, child);
		} else if (child.type === 'file') {
			alterClass(<HTMLSpanElement>li.children[0].children[0], CLASS_PENDING_REVIEW, !child.reviewed);
		}
	}
}

function updateFileTreeHtmlFileReviewed(elem: HTMLElement, folder: FileTreeFolder, filePath: string) {
	let path = filePath;
	const update = (elem: HTMLElement, folder: FileTreeFolder) => {
		let ul = getChildUl(elem);
		if (ul === null) return;

		for (let i = 0; i < ul.children.length; i++) {
			let li = <HTMLLIElement>ul.children[i];
			let pathSeg = decodeURIComponent(li.dataset.pathseg!);
			if (path === pathSeg || path.startsWith(pathSeg + '/')) {
				let child = getChildByPathSegment(folder, pathSeg);
				if (child.type === 'folder') {
					alterClass(<HTMLSpanElement>li.children[0], CLASS_PENDING_REVIEW, !child.reviewed);
					path = path.substring(pathSeg.length + 1);
					update(li, child);
				} else if (child.type === 'file') {
					alterClass(<HTMLSpanElement>li.children[0].children[0], CLASS_PENDING_REVIEW, !child.reviewed);
				}
				break;
			}
		}
	};
	update(elem, folder);
}

function getFilesInTree(folder: FileTreeFolder, gitFiles: ReadonlyArray<GG.GitFileChange>) {
	let files: string[] = [];
	const scanFolder = (folder: FileTreeFolder) => {
		let keys = Object.keys(folder.contents);
		for (let i = 0; i < keys.length; i++) {
			let cur = folder.contents[keys[i]];
			if (cur.type === 'folder') {
				scanFolder(cur);
			} else if (cur.type === 'file') {
				files.push(gitFiles[cur.index].newFilePath);
			}
		}
	};
	scanFolder(folder);
	return files;
}

function sortFolderKeys(folder: FileTreeFolder) {
	let keys = Object.keys(folder.contents);
	keys.sort((a, b) => folder.contents[a].type !== 'file' && folder.contents[b].type === 'file' ? -1 : folder.contents[a].type === 'file' && folder.contents[b].type !== 'file' ? 1 : folder.contents[a].name.localeCompare(folder.contents[b].name));
	return keys;
}

function getChildByPathSegment(folder: FileTreeFolder, pathSeg: string) {
	let cur: FileTreeNode = folder, comps = pathSeg.split('/');
	for (let i = 0; i < comps.length; i++) {
		cur = (<FileTreeFolder>cur).contents[comps[i]];
	}
	return cur;
}


/* Repository State Helpers */

function getCommitOrdering(repoValue: GG.RepoCommitOrdering): GG.CommitOrdering {
	switch (repoValue) {
		case GG.RepoCommitOrdering.Default:
			return initialState.config.commitOrdering;
		case GG.RepoCommitOrdering.Date:
			return GG.CommitOrdering.Date;
		case GG.RepoCommitOrdering.AuthorDate:
			return GG.CommitOrdering.AuthorDate;
		case GG.RepoCommitOrdering.Topological:
			return GG.CommitOrdering.Topological;
	}
}

function getShowRemoteBranches(repoValue: GG.BooleanOverride) {
	return repoValue === GG.BooleanOverride.Default
		? initialState.config.showRemoteBranches
		: repoValue === GG.BooleanOverride.Enabled;
}

function getSimplifyByDecoration(repoValue: GG.BooleanOverride) {
	return repoValue === GG.BooleanOverride.Default
		? initialState.config.simplifyByDecoration
		: repoValue === GG.BooleanOverride.Enabled;
}

function getShowStashes(repoValue: GG.BooleanOverride) {
	return repoValue === GG.BooleanOverride.Default
		? initialState.config.showStashes
		: repoValue === GG.BooleanOverride.Enabled;
}

function getShowTags(repoValue: GG.BooleanOverride) {
	return repoValue === GG.BooleanOverride.Default
		? initialState.config.showTags
		: repoValue === GG.BooleanOverride.Enabled;
}

function getIncludeCommitsMentionedByReflogs(repoValue: GG.BooleanOverride) {
	return repoValue === GG.BooleanOverride.Default
		? initialState.config.includeCommitsMentionedByReflogs
		: repoValue === GG.BooleanOverride.Enabled;
}

function getOnlyFollowFirstParent(repoValue: GG.BooleanOverride) {
	return repoValue === GG.BooleanOverride.Default
		? initialState.config.onlyFollowFirstParent
		: repoValue === GG.BooleanOverride.Enabled;
}

function getOnRepoLoadShowCheckedOutBranch(repoValue: GG.BooleanOverride) {
	return repoValue === GG.BooleanOverride.Default
		? initialState.config.onRepoLoad.showCheckedOutBranch
		: repoValue === GG.BooleanOverride.Enabled;
}

function getOnRepoLoadShowSpecificBranches(repoValue: string[] | null) {
	return repoValue === null
		? initialState.config.onRepoLoad.showSpecificBranches
		: repoValue;
}


/* Miscellaneous Helper Methods */

function haveFilesChanged(oldFiles: ReadonlyArray<GG.GitFileChange> | null, newFiles: ReadonlyArray<GG.GitFileChange> | null) {
	if ((oldFiles === null) !== (newFiles === null)) {
		return true;
	} else if (oldFiles === null && newFiles === null) {
		return false;
	} else {
		return !arraysEqual(oldFiles!, newFiles!, (a, b) => a.additions === b.additions && a.deletions === b.deletions && a.newFilePath === b.newFilePath && a.oldFilePath === b.oldFilePath && a.type === b.type);
	}
}

function abbrevCommit(commitHash: string) {
	return commitHash.substring(0, 8);
}

function getRepoDropdownOptions(repos: Readonly<GG.GitRepoSet>) {
	const repoPaths = getSortedRepositoryPaths(repos, initialState.config.repoDropdownOrder);
	const paths: string[] = [], names: string[] = [], distinctNames: string[] = [], firstSep: number[] = [];
	const resolveAmbiguous = (indexes: number[]) => {
		// Find ambiguous names within indexes
		let firstOccurrence: { [name: string]: number } = {}, ambiguous: { [name: string]: number[] } = {};
		for (let i = 0; i < indexes.length; i++) {
			let name = distinctNames[indexes[i]];
			if (typeof firstOccurrence[name] === 'number') {
				// name is ambiguous
				if (typeof ambiguous[name] === 'undefined') {
					// initialise ambiguous array with the first occurrence
					ambiguous[name] = [firstOccurrence[name]];
				}
				ambiguous[name].push(indexes[i]); // append current ambiguous index
			} else {
				firstOccurrence[name] = indexes[i]; // set the first occurrence of the name
			}
		}

		let ambiguousNames = Object.keys(ambiguous);
		for (let i = 0; i < ambiguousNames.length; i++) {
			// For each ambiguous name, resolve the ambiguous indexes
			let ambiguousIndexes = ambiguous[ambiguousNames[i]], retestIndexes = [];
			for (let j = 0; j < ambiguousIndexes.length; j++) {
				let ambiguousIndex = ambiguousIndexes[j];
				let nextSep = paths[ambiguousIndex].lastIndexOf('/', paths[ambiguousIndex].length - distinctNames[ambiguousIndex].length - 2);
				if (firstSep[ambiguousIndex] < nextSep) {
					// prepend the addition path and retest
					distinctNames[ambiguousIndex] = paths[ambiguousIndex].substring(nextSep + 1);
					retestIndexes.push(ambiguousIndex);
				} else {
					distinctNames[ambiguousIndex] = paths[ambiguousIndex];
				}
			}
			if (retestIndexes.length > 1) {
				// If there are 2 or more indexes that may be ambiguous
				resolveAmbiguous(retestIndexes);
			}
		}
	};

	// Initialise recursion
	const indexes = [];
	for (let i = 0; i < repoPaths.length; i++) {
		firstSep.push(repoPaths[i].indexOf('/'));
		const repo = repos[repoPaths[i]];
		if (repo.name) {
			// A name has been set for the repository
			paths.push(repoPaths[i]);
			names.push(repo.name);
			distinctNames.push(repo.name);
		} else if (firstSep[i] === repoPaths[i].length - 1 || firstSep[i] === -1) {
			// Path has no slashes, or a single trailing slash ==> use the path as the name
			paths.push(repoPaths[i]);
			names.push(repoPaths[i]);
			distinctNames.push(repoPaths[i]);
		} else {
			paths.push(repoPaths[i].endsWith('/') ? repoPaths[i].substring(0, repoPaths[i].length - 1) : repoPaths[i]); // Remove trailing slash if it exists
			let name = paths[i].substring(paths[i].lastIndexOf('/') + 1);
			names.push(name);
			distinctNames.push(name);
			indexes.push(i);
		}
	}
	resolveAmbiguous(indexes);

	const options: DropdownOption[] = [];
	for (let i = 0; i < repoPaths.length; i++) {
		let hint;
		if (names[i] === distinctNames[i]) {
			// Name is distinct, no hint needed
			hint = '';
		} else {
			// Hint path is the prefix of the distinctName before the common suffix with name
			let hintPath = distinctNames[i].substring(0, distinctNames[i].length - names[i].length - 1);

			// Keep two informative directories
			let hintComps = hintPath.split('/');
			let keepDirs = hintComps[0] !== '' ? 2 : 3;
			if (hintComps.length > keepDirs) hintComps.splice(keepDirs, hintComps.length - keepDirs, '...');

			// Construct the hint
			hint = (distinctNames[i] !== paths[i] ? '.../' : '') + hintComps.join('/');
		}
		options.push({ name: names[i], value: repoPaths[i], hint: hint });
	}
	return options;
}

function runAction(msg: GG.RequestMessage, action: string) {
	dialog.showActionRunning(action);
	sendMessage(msg);
}

function getBranchLabels(heads: ReadonlyArray<string>, remotes: ReadonlyArray<GG.GitCommitRemote>, hiddenBranches: ReadonlyArray<string> = []) {
	let headLabels: { name: string; remotes: string[] }[] = [], headLookup: { [name: string]: number } = {}, remoteLabels: ReadonlyArray<GG.GitCommitRemote>;
	for (let i = 0; i < heads.length; i++) {
		if (!hiddenBranches.includes('refs/heads/' + heads[i])) {
			headLabels.push({ name: heads[i], remotes: [] });
			headLookup[heads[i]] = headLabels.length - 1;
		}
	}
	const visibleRemotes = remotes.filter((remote) => !hiddenBranches.includes('refs/remotes/' + remote.name));
	if (initialState.config.referenceLabels.combineLocalAndRemoteBranchLabels) {
		let remainingRemoteLabels = [];
		for (let i = 0; i < visibleRemotes.length; i++) {
			if (visibleRemotes[i].remote !== null) {
				let branchName = visibleRemotes[i].name.substring(visibleRemotes[i].remote!.length + 1);
				if (typeof headLookup[branchName] === 'number') {
					headLabels[headLookup[branchName]].remotes.push(visibleRemotes[i].remote!);
					continue;
				}
			}
			remainingRemoteLabels.push(visibleRemotes[i]);
		}
		remoteLabels = remainingRemoteLabels;
	} else {
		remoteLabels = visibleRemotes;
	}
	return { heads: headLabels, remotes: remoteLabels };
}

function findCommitElemWithId(elems: HTMLCollectionOf<HTMLElement>, id: number | null) {
	if (id === null) return null;
	let findIdStr = id.toString();
	for (let i = 0; i < elems.length; i++) {
		if (findIdStr === elems[i].dataset.id) return elems[i];
	}
	return null;
}

function generateSignatureHtml(signature: GG.GitSignature) {
	return '<span class="signatureInfo ' + signature.status + '" title="' + localize(GIT_SIGNATURE_STATUS_DESCRIPTIONS[signature.status]) + ':'
		+ ` ${localize('Signed by')} ` + escapeHtml(signature.signer !== '' ? signature.signer : localize('<Unknown>'))
		+ ' (' + localize('GPG Key Id: ') + escapeHtml(signature.key !== '' ? signature.key : localize('<Unknown>')) + ')">'
		+ (signature.status === GG.GitSignatureStatus.GoodAndValid
			? SVG_ICONS.passed
			: signature.status === GG.GitSignatureStatus.Bad
				? SVG_ICONS.failed
				: SVG_ICONS.inconclusive)
		+ '</span>';
}

function closeDialogAndContextMenu() {
	if (dialog.isOpen()) dialog.close();
	if (contextMenu.isOpen()) contextMenu.close();
}
