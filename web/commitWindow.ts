interface CommitRange {
	readonly start: number;
	readonly end: number; // Exclusive
}

/** Keep row indices in graph coordinates, including gaps before and after pinned details. */
class CommitWindow {
	private readonly buffer = 24;
	private readonly rows = new Map<number, HTMLTableRowElement>();
	private readonly spacers: HTMLTableRowElement[] = [];
	private range: CommitRange = { start: 0, end: 0 };
	private rowHeight = 24;

	constructor(private readonly body: HTMLTableSectionElement, private readonly count: number,
		private readonly renderRow: (index: number) => string) {
		body.parentElement?.setAttribute('aria-rowcount', String(count + 1));
	}

	public get visible(): CommitRange { return this.range; }
	public get height(): number { return this.rowHeight; }

	public update(top: number, height: number, expanded: number | null, extra: number, pins: number[]): boolean {
		const rowAt = (y: number) => {
			const gap = expanded === null ? 0 : Math.min(extra, Math.max(0, y - (expanded + 1) * this.rowHeight));
			return Math.max(0, Math.min(this.count, Math.floor((y - gap) / this.rowHeight)));
		};
		const first = rowAt(top), last = rowAt(top + height) + 1;
		const { start, end } = this.range;
		const margin = this.buffer / 2;
		const keep = end > start && (start === 0 || first >= start + margin) && (end === this.count || last <= end - margin);
		if (!keep) {
			this.range = this.count <= 200 ? { start: 0, end: this.count } : {
				start: Math.max(0, first - this.buffer), end: Math.min(this.count, last + this.buffer)
			};
		}
		const indices = new Set<number>();
		for (let i = this.range.start; i < this.range.end; i++) indices.add(i);
		for (const pin of pins) if (pin >= 0 && pin < this.count) indices.add(pin);
		if (keep && indices.size === this.rows.size && pins.every(i => this.rows.has(i))) return false;

		for (const [i, row] of this.rows) {
			if (!indices.has(i)) {
				row.remove();
				this.rows.delete(i);
			}
		}
		for (const spacer of this.spacers) spacer.remove();
		this.spacers.length = 0;
		// Insert new rows around retained ones, without detaching the inline details or its focused controls.
		let before: HTMLTableRowElement | null = null, boundary = this.count;
		for (const i of Array.from(indices).sort((a, b) => b - a)) {
			if (i + 1 < boundary) before = this.spacer(boundary - i - 1, before);
			let row = this.rows.get(i);
			if (!row) {
				if (before) before.insertAdjacentHTML('beforebegin', this.renderRow(i));
				else this.body.insertAdjacentHTML('beforeend', this.renderRow(i));
				const inserted: Element | null = before ? before.previousElementSibling : this.body.lastElementChild;
				if (!(inserted instanceof HTMLTableRowElement)) throw new Error('Missing commit row');
				row = inserted;
				row.setAttribute('aria-rowindex', String(i + 2));
				this.rows.set(i, row);
			}
			before = row;
			boundary = i;
		}
		if (boundary > 0) this.spacer(boundary, before);
		// The first row shares half of the collapsed header border, unlike ordinary rows.
		const measured = this.rows.get(Math.max(1, this.range.start))?.getBoundingClientRect().height;
		if (measured && measured !== this.rowHeight) {
			this.rowHeight = measured;
			for (const spacer of this.spacers) spacer.style.height = Number(spacer.dataset.rows) * measured + 'px';
		}
		return true;
	}

	private spacer(rows: number, before: HTMLTableRowElement | null) {
		const spacer = document.createElement('tr');
		spacer.setAttribute('aria-hidden', 'true');
		spacer.dataset.rows = String(rows);
		spacer.style.height = rows * this.rowHeight + 'px';
		this.spacers.push(spacer);
		return this.body.insertBefore(spacer, before);
	}
}
