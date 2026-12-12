interface FindWidgetState {
	readonly text: string;
	readonly visible: boolean;
}

/** Keep matches in graph order, independent of which rows are mounted. */
class FindWidget {
	private readonly widgetElem = document.createElement('div');
	private readonly inputElem: HTMLInputElement;
	private readonly previous: HTMLButtonElement;
	private readonly next: HTMLButtonElement;
	private readonly status: HTMLElement;
	private timer: number | null = null;
	private requestId = 0;
	private searchingRepo: string | null = null;
	private waitingForGraph = false;
	private composing = false;
	private matches: readonly GG.FindCommitMatch[] = [];
	private matchedHashes = new Map<string, GG.FindCommitMatch>();
	private position = -1;
	private backwards = false;
	private pattern: RegExp | null = null;

	constructor(private readonly view: GitGraphView) {
		this.widgetElem.className = 'findWidget';
		this.widgetElem.innerHTML = '<div class="findBar" role="search">' +
			`<input id="findInput" type="text" placeholder="${localize('Commit message, hash or stash@{0}')}" aria-label="${localize('Commit message, hash or stash name')}" spellcheck="false" disabled/>` +
			`<button id="findCaseSensitive" title="${localize('Match Case')}" aria-label="${localize('Match Case')}">Aa</button>` +
			`<button id="findRegex" title="${localize('Use Regular Expression')}" aria-label="${localize('Use Regular Expression')}">.*</button>` +
			'<span id="findPosition" role="status"></span>' +
			`<button id="findPrev" title="${localize('Previous match (Shift+Enter)')}" aria-label="${localize('Previous match')}" disabled>` + SVG_ICONS.arrowUp + '</button>' +
			`<button id="findNext" title="${localize('Next match (Enter)')}" aria-label="${localize('Next match')}" disabled>` + SVG_ICONS.arrowDown + '</button>' +
			`<button id="findOpenCdv" title="${localize('Open details for the current match')}" aria-label="${localize('Open details for the current match')}">` + SVG_ICONS.cdv + '</button>' +
			`<button id="findClose" title="${localize('Close (Escape)')}" aria-label="${localize('Close')}">` + SVG_ICONS.close + '</button></div>';
		document.body.appendChild(this.widgetElem);
		this.inputElem = this.widgetElem.querySelector('input')!;
		this.status = this.widgetElem.querySelector('#findPosition')!;
		this.previous = this.widgetElem.querySelector('#findPrev')!;
		this.next = this.widgetElem.querySelector('#findNext')!;
		this.bindOption('#findCaseSensitive', 'findIsCaseSensitive');
		this.bindOption('#findRegex', 'findIsRegex');
		this.bindOption('#findOpenCdv', 'findOpenCommitDetailsView');
		this.widgetElem.querySelector('#findClose')!.addEventListener('click', () => this.close());
		this.previous.addEventListener('click', () => this.move(-1));
		this.next.addEventListener('click', () => this.move(1));
		this.inputElem.addEventListener('input', e => {
			this.composing = e instanceof InputEvent && e.isComposing;
			this.changed();
		});
		this.inputElem.addEventListener('compositionend', () => {
			this.composing = false;
			this.changed();
		});
		this.inputElem.addEventListener('keydown', e => {
			if (e.isComposing || !['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
			handledEvent(e);
			this.move(e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey) ? -1 : 1);
		});
	}

	private bindOption(selector: string, key: 'findIsCaseSensitive' | 'findIsRegex' | 'findOpenCommitDetailsView') {
		const button = this.widgetElem.querySelector<HTMLButtonElement>(selector)!;
		button.setAttribute('aria-pressed', String(workspaceState[key]));
		button.addEventListener('click', () => {
			const value = !workspaceState[key];
			updateWorkspaceViewState(key, value);
			button.setAttribute('aria-pressed', String(value));
			if (key !== 'findOpenCommitDetailsView') this.changed();
			else if (value && this.position >= 0) this.view.showFindMatch(this.matches[this.position]);
			this.inputElem.focus();
		});
	}

	public graphChanging() {
		this.waitingForGraph = true;
		if (this.isVisible()) this.changed();
	}

	public graphReady() {
		if (!this.waitingForGraph) return;
		this.waitingForGraph = false;
		if (this.isVisible() && this.pattern) this.search(this.backwards);
	}

	public graphFailed() {
		this.waitingForGraph = false;
		if (!this.isVisible() || !this.pattern) return;
		const pattern = this.pattern;
		this.reset();
		this.pattern = pattern;
		this.status.textContent = localize('Retry (Enter)');
		this.status.title = localize('Could not load the graph. Search again.');
	}

	private reset() {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		if (this.searchingRepo !== null) {
			sendMessage({ command: 'cancelFindCommits', repo: this.searchingRepo, requestId: this.requestId });
			this.searchingRepo = null;
		}
		this.view.showFindMatch(null);
		this.matches = [];
		this.matchedHashes.clear();
		this.position = -1;
		this.pattern = null;
		this.status.textContent = this.status.title = '';
		this.inputElem.removeAttribute('aria-invalid');
		this.next.disabled = this.previous.disabled = true;
		this.refresh();
	}

	private changed() {
		this.backwards = false;
		this.reset();
		this.view.saveState();
		const query = this.inputElem.value;
		if (!query || this.composing || (!workspaceState.findIsRegex && !query.trim())) return;
		try {
			const source = workspaceState.findIsRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			this.pattern = new RegExp(source, workspaceState.findIsCaseSensitive ? 'gu' : 'giu');
		} catch (error) {
			this.inputElem.setAttribute('aria-invalid', 'true');
			this.status.textContent = localize('Invalid regex');
			this.status.title = String(error);
			return;
		}
		if (!this.waitingForGraph) this.timer = window.setTimeout(() => this.search(false), 300);
	}

	private search(backwards: boolean) {
		if (!this.pattern || this.waitingForGraph || this.searchingRepo !== null) return;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		if (!this.view.prepareFind()) {
			this.backwards = backwards;
			return;
		}
		const graph = this.view.getCommitRequest();
		this.searchingRepo = graph.repo;
		this.backwards = backwards;
		this.status.textContent = localize('Searching...');
		this.status.title = '';
		sendMessage({
			command: 'findCommits', repo: graph.repo, graph, requestId: ++this.requestId,
			query: this.inputElem.value, caseSensitive: workspaceState.findIsCaseSensitive, regex: workspaceState.findIsRegex
		});
	}

	public receive(msg: GG.ResponseFindCommits) {
		if (msg.repo !== this.searchingRepo || msg.requestId !== this.requestId) return;
		this.searchingRepo = null;
		if (msg.error !== null) {
			this.status.textContent = msg.error.includes('Regular expression timed out') ? localize('Regex timed out') : localize('Retry (Enter)');
			this.status.title = msg.error;
			return;
		}
		this.matches = msg.matches;
		this.matchedHashes = new Map(msg.matches.map(match => [match.hash, match]));
		if (!this.matches.length) {
			this.status.textContent = localize('No Results');
			return;
		}
		this.previous.disabled = this.next.disabled = false;
		this.select(this.backwards ? this.matches.length - 1 : 0);
	}

	public showStaleMatch() {
		const pattern = this.pattern;
		this.reset();
		this.pattern = pattern;
		this.status.textContent = localize('Retry (Enter)');
		this.status.title = localize('History changed. Search again.');
	}

	private move(direction: number) {
		this.inputElem.focus();
		if (!this.matches.length) this.search(direction < 0);
		else this.select((this.position + direction + this.matches.length) % this.matches.length);
	}

	private select(index: number) {
		this.position = index;
		this.status.textContent = (index + 1) + ` ${localize('of')} ` + this.matches.length;
		this.view.showFindMatch(this.matches[index]);
		this.refresh();
	}

	public get currentHash(): string | null {
		return this.matches[this.position]?.hash ?? null;
	}

	public refresh() {
		const commits = this.view.getCommits();
		for (const row of Array.from(getCommitElems())) {
			const commit = commits[Number(row.dataset.id)];
			const matched = commit && this.matchedHashes.get(commit.hash);
			alterClass(row, 'findCurrentCommit', !!matched && commit.hash === this.currentHash);
			if (row.dataset.findQuery && !matched) {
				for (const mark of Array.from(row.querySelectorAll('.findMatch'))) {
					const parent = mark.parentNode!;
					mark.replaceWith(document.createTextNode(mark.textContent!));
					parent.normalize();
				}
				delete row.dataset.findQuery;
			}
			if (!matched || row.dataset.findQuery || !this.pattern) continue;
			row.dataset.findQuery = 'true';
			const ranges = matched.ranges;
			this.highlight(row.querySelector('.description > .text'), commit.message, ranges?.message);
			if (workspaceState.findIsRegex || /^[0-9a-f]{4,64}$/i.test(this.inputElem.value)) {
				this.highlight(row.querySelector('td.hashCol'), commit.hash, ranges?.hash, true);
			}
			if (commit.stash) this.highlight(row.querySelector('.stash .gitRefName'), commit.stash.selector.replace(/^refs\//, ''), ranges?.selector);
		}
	}

	/** Match the full field once, then project ranges onto visible text nodes (including formatted messages). */
	private highlight(element: HTMLElement | null, field: string, ranges: [number, number][] = [], prefixOnly = false) {
		if (!element || !this.pattern) return;
		const text = element.textContent ?? '';
		const start = field.indexOf(text);
		const value = start < 0 ? text : field;
		// Never re-run a user expression on the UI thread, even for a body-only match.
		if (!workspaceState.findIsRegex) {
			const pattern = prefixOnly ? new RegExp('^' + this.inputElem.value, 'gi') : this.pattern;
			pattern.lastIndex = 0;
			let match: RegExpExecArray | null;
			while ((match = pattern.exec(value)) !== null) ranges.push([match.index, pattern.lastIndex]);
		}
		if (!ranges.length) return;
		let offset = Math.max(0, start);
		for (const node of getChildNodesWithTextContent(element)) {
			if (!(node instanceof Text)) continue;
			const fragment = document.createDocumentFragment();
			let cursor = 0;
			for (const [from, to] of ranges) {
				const left = Math.max(0, from - offset), right = Math.min(node.length, to - offset);
				if (left >= right) continue;
				const mark = document.createElement('span');
				mark.className = 'findMatch';
				mark.textContent = node.data.slice(left, right);
				fragment.append(node.data.slice(cursor, left), mark);
				cursor = right;
			}
			offset += node.length;
			if (cursor) {
				fragment.append(node.data.slice(cursor));
				node.replaceWith(fragment);
			}
		}
	}

	public isVisible() {
		return !this.inputElem.disabled;
	}

	public show(transition: boolean) {
		this.inputElem.disabled = false;
		alterClass(this.widgetElem, CLASS_TRANSITION, transition);
		this.widgetElem.classList.add(CLASS_ACTIVE);
		this.inputElem.focus();
		this.inputElem.select();
		this.view.saveState();
	}

	public close() {
		if (!this.isVisible()) return;
		this.widgetElem.classList.add(CLASS_TRANSITION);
		this.widgetElem.classList.remove(CLASS_ACTIVE);
		this.inputElem.value = '';
		this.inputElem.disabled = true;
		this.composing = false;
		this.changed();
	}

	public getState(): FindWidgetState {
		return { text: this.inputElem.value, visible: this.isVisible() };
	}

	public restoreState(state: FindWidgetState) {
		if (!state.visible) return;
		this.inputElem.value = state.text;
		this.show(false);
		this.changed();
	}
}
