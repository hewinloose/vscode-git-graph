/** Completes one repository path without applying the graph filter. */
class PathSuggestions {
	private readonly list = document.createElement('div');
	private readonly status = document.createElement('div');
	private input!: HTMLInputElement;
	private requestId = 0;
	private state: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
	private paths: string[] = [];
	private active = -1;

	constructor(private readonly repo: () => string) {
		this.list.id = 'pathSuggestions';
		this.list.setAttribute('role', 'listbox');
		this.list.setAttribute('aria-label', localize('Repository paths'));
		this.status.className = 'pathSuggestionStatus';
		this.status.setAttribute('role', 'status');
	}

	public attach(input: HTMLInputElement, menu: HTMLElement) {
		this.input = input;
		menu.append(this.list, this.status);
		input.setAttribute('role', 'combobox');
		input.setAttribute('aria-autocomplete', 'list');
		input.setAttribute('aria-controls', this.list.id);
		input.setAttribute('aria-expanded', 'false');
		input.autocomplete = 'off';
		input.addEventListener('input', () => this.render());
		input.addEventListener('keydown', e => {
			const count = this.list.childElementCount;
			if (e.isComposing || e.keyCode === 229 || !count) return;
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				handledEvent(e);
				this.list.children[this.active]?.setAttribute('aria-selected', 'false');
				this.active = e.key === 'ArrowDown' ? (this.active + 1) % count : (this.active <= 0 ? count - 1 : this.active - 1);
				const option = this.list.children[this.active];
				option.setAttribute('aria-selected', 'true');
				input.setAttribute('aria-activedescendant', option.id);
				option.scrollIntoView({ block: 'nearest' });
			} else if (e.key === 'Enter' && this.active >= 0) {
				handledEvent(e);
				this.choose(this.list.children[this.active].getAttribute('title')!);
			}
		});
	}

	public open() {
		this.close();
	}

	public close() {
		this.requestId++;
		this.state = 'idle';
		this.paths = [];
		this.clear();
	}

	private clear() {
		this.active = -1;
		this.list.replaceChildren();
		this.status.textContent = '';
		this.input.removeAttribute('aria-activedescendant');
		this.input.setAttribute('aria-expanded', 'false');
	}

	public receive(msg: GG.ResponseLoadPaths) {
		if (this.state !== 'loading' || msg.repo !== this.repo() || msg.requestId !== this.requestId) return;
		if (msg.error !== null) {
			this.state = 'error';
			this.render();
			return;
		}
		const folders = new Set<string>();
		for (const path of msg.paths) {
			for (let slash = path.indexOf('/'); slash >= 0; slash = path.indexOf('/', slash + 1)) {
				folders.add(path.slice(0, slash + 1));
			}
		}
		const nested: string[] = [];
		for (const group of [folders, msg.paths]) {
			for (const path of group) {
				if (/[,\r\n]/.test(path) || path.trim() !== path) continue;
				const slash = path.indexOf('/');
				if (slash < 0 || slash === path.length - 1) this.paths.push(path);
				else nested.push(path);
			}
		}
		this.paths = this.paths.concat(nested);
		this.state = 'ready';
		this.render();
	}

	private choose(path: string) {
		this.input.value = path;
		this.input.setCustomValidity('');
		this.input.focus();
		if (path.endsWith('/')) this.render(true);
		else this.clear();
	}

	private render(folder = false) {
		this.clear();
		const query = this.input.value.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').toLowerCase();
		if (!query || query.includes(',')) return;
		if (this.state === 'idle') {
			this.state = 'loading';
			sendMessage({ command: 'loadPaths', repo: this.repo(), requestId: this.requestId });
		}
		if (this.state !== 'ready') {
			this.status.textContent = this.state === 'loading' ? localize('Loading paths...') : localize('Could not load repository paths.');
			return;
		}
		const matches = document.createDocumentFragment();
		for (const path of this.paths) {
			if (folder ? !path.startsWith(this.input.value) || path === this.input.value : !path.toLowerCase().includes(query)) continue;
			if (matches.childElementCount === 50) {
				this.status.textContent = localize('First 50 matches');
				break;
			}
			const option = document.createElement('div');
			option.id = 'pathSuggestion-' + matches.childElementCount;
			option.setAttribute('role', 'option');
			option.setAttribute('aria-selected', 'false');
			option.title = path;
			option.textContent = path;
			option.addEventListener('mousedown', e => e.preventDefault());
			option.addEventListener('click', () => this.choose(path));
			matches.append(option);
		}
		this.list.replaceChildren(matches);
		this.list.scrollTop = 0;
		if (this.list.childElementCount) this.input.setAttribute('aria-expanded', 'true');
		else this.status.textContent = localize('No matching suggestions.');
	}
}
