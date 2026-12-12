type HistoryQuery = Pick<GG.RequestSearchHistory, 'query' | 'path' | 'followFrom'>;

interface HistoryActions {
	readonly repo: () => string;
	readonly jump: (hash: string) => void;
}

class HistoryWidget {
	private readonly panel = document.createElement('dialog');
	private readonly title = document.createElement('span');
	private readonly content = document.createElement('div');
	private readonly results = document.createElement('div');
	private readonly status = document.createElement('div');
	private readonly more: HTMLButtonElement;
	private readonly compare: HTMLButtonElement;
	private readonly selected = new Map<number, GG.HistoryEntry>();
	private requestId = 0;
	private query: HistoryQuery | null = null;
	private count = 0;

	constructor(private readonly actions: HistoryActions) {
		this.panel.id = 'historyWidget';
		this.panel.setAttribute('aria-label', localize('File history'));
		const header = document.createElement('header');
		this.compare = this.button(localize('Compare versions'), () => this.compareVersions());
		const close = this.button('\u00d7', () => this.reset());
		close.setAttribute('aria-label', localize('Close'));
		header.append(this.title, this.compare, close);
		this.panel.append(header);
		this.panel.addEventListener('keydown', e => e.stopPropagation());
		this.panel.addEventListener('cancel', () => this.reset());
		document.body.append(this.panel);
		this.status.setAttribute('role', 'status');
		this.content.className = 'historyContent';
		this.more = this.button(localize('Load more'), () => this.load());
		this.content.append(this.status, this.results, this.more);
	}

	public reset() {
		this.panel.close();
		this.requestId++;
		this.query = null;
		this.selected.clear();
		this.results.replaceChildren();
		this.content.remove();
	}

	private button(text: string, action: () => void) {
		const button = document.createElement('button');
		button.type = 'button';
		button.textContent = text;
		button.addEventListener('click', action);
		return button;
	}

	public fileHistory(path: string, followFrom: string) {
		this.title.textContent = `${localize('File history:')} ` + path + ' @ ' + abbrevCommit(followFrom);
		this.start(this.panel, { query: '', path, followFrom });
		this.panel.showModal();
	}

	private start(parent: HTMLElement, query: HistoryQuery) {
		this.query = query;
		this.count = 0;
		this.selected.clear();
		this.compare.disabled = true;
		this.results.replaceChildren();
		parent.append(this.content);
		this.content.scrollTop = 0;
		this.load();
	}

	private load() {
		if (!this.query) return;
		this.status.textContent = localize('Loading history...');
		this.more.hidden = true;
		sendMessage({ command: 'searchHistory', repo: this.actions.repo(), requestId: ++this.requestId, offset: this.count, ...this.query });
	}

	public receive(msg: GG.ResponseSearchHistory) {
		if (msg.repo !== this.actions.repo() || msg.requestId !== this.requestId) return;
		if (!this.query) return;
		this.requestId++;
		this.more.hidden = !msg.more && msg.error === null;
		this.more.textContent = msg.error === null ? localize('Load more') : localize('Retry');
		if (msg.error !== null) {
			this.status.textContent = msg.error;
			return;
		}
		for (const entry of msg.entries) {
			const index = this.count++;
			const row = document.createElement('div');
			row.className = 'historyRow';
			const label = entry.stashSelector ? entry.stashSelector + '  ' + entry.message : entry.message;
			const link = this.button(label, () => {
				this.reset();
				this.actions.jump(entry.hash);
			});
			link.className = 'historyLink';
			link.title = entry.hash;
			const meta = [abbrevCommit(entry.hash), entry.author, new Date(entry.date * 1000).toLocaleString()];
			meta.push(entry.path ?? localize('Deleted'));
			const detail = document.createElement('small');
			detail.textContent = meta.join(' / ');
			link.append(detail);
			row.append(link);
			if (entry.path !== null) this.fileActions(row, entry, index, entry.path);
			this.results.append(row);
		}
		this.status.textContent = this.count ? this.count + (msg.more ? '+' : '') + ` ${localize('results')}` : localize('No matching commits.');
	}

	private fileActions(row: HTMLElement, entry: GG.HistoryEntry, index: number, path: string) {
		const select = document.createElement('input');
		select.setAttribute('aria-label', `${localize('Compare')} ` + abbrevCommit(entry.hash));
		select.type = 'checkbox';
		select.disabled = this.selected.size === 2;
		select.addEventListener('change', () => {
			if (select.checked) this.selected.set(index, entry);
			else this.selected.delete(index);
			this.compare.disabled = this.selected.size !== 2;
			this.results.querySelectorAll('input').forEach(input => { input.disabled = !input.checked && this.selected.size === 2; });
		});
		row.prepend(select);
		row.append(this.button(localize('View'), () => sendMessage({ command: 'viewFileAtRevision', repo: this.actions.repo(), hash: entry.hash, filePath: path })));
	}

	private compareVersions() {
		const [older, newer] = Array.from(this.selected.keys()).sort((a, b) => b - a).map(i => this.selected.get(i));
		if (!older?.path || !newer?.path) return;
		sendMessage({
			command: 'viewDiff', repo: this.actions.repo(), fromHash: older.hash, toHash: newer.hash,
			oldFilePath: older.path, newFilePath: newer.path,
			type: older.path === newer.path ? GG.GitFileStatus.Modified : GG.GitFileStatus.Renamed
		});
	}
}
