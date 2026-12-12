import * as cp from 'child_process';
import { Worker } from 'worker_threads';
import { FindCommitMatch, GitStash } from './types';

interface RecordFields {
	hash: string;
	message: string;
	body?: string;
	selector?: string;
	count: number;
}

/** Read complete NUL fields, preserving UTF-8 code points and partial fields across pipe reads. */
export async function* readFields(git: cp.ChildProcessWithoutNullStreams, signal?: AbortSignal) {
	let stderr = '', failure: Error | undefined;
	const closed = new Promise<number | null>(resolve => {
		git.on('error', error => { failure = error; });
		git.once('close', resolve);
	});
	git.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
	const stop = () => { if (git.exitCode === null && !git.killed) git.kill(); };
	signal?.addEventListener('abort', stop);
	try {
		let partial = '';
		for await (const chunk of git.stdout.setEncoding('utf8')) {
			if (signal?.aborted) break;
			const fields = (partial + chunk).split('\0');
			partial = fields.pop()!;
			for (const field of fields) yield field;
		}
		const code = await closed;
		if (failure) throw failure;
		if (code !== 0) throw new Error(stderr.trim() || 'Git log failed.');
		if (partial.trim()) throw new Error('Incomplete Git log output.');
	} finally {
		signal?.removeEventListener('abort', stop);
		stop();
	}
}

// Only static code runs in the worker. The expression and the records are structured-cloned data.
const REGEX_WORKER = `
const { parentPort, workerData } = require('worker_threads');
const pattern = new RegExp(workerData.source, workerData.flags);
parentPort.on('message', records => {
	const matches = [];
	for (const record of records) {
		let found = false;
		const ranges = {};
		for (const key of ['hash', 'message', 'selector']) {
			const value = record[key];
			if (value === undefined) continue;
			pattern.lastIndex = 0;
			for (const match of value.matchAll(pattern)) {
				found = true;
				if (!match[0].length) continue;
				if (!ranges[key]) ranges[key] = [];
				ranges[key].push([match.index, match.index + match[0].length]);
				if (ranges[key].length === 128) break;
			}
		}
		pattern.lastIndex = 0;
		if (found || (record.body !== undefined && pattern.test(record.body))) {
			matches.push({ hash: record.hash, count: record.count, ranges });
		}
	}
	parentPort.postMessage(matches);
});`;

/** Exactly one batch is in flight. A blocked RegExp cannot delay cancellation on the host. */
class RegexScanner {
	private readonly worker: Worker;
	private failure: Error | null = null;
	private rejectBatch: ((error: Error) => void) | null = null;

	constructor(expression: RegExp, private readonly signal?: AbortSignal) {
		this.worker = new Worker(REGEX_WORKER, { eval: true, workerData: { source: expression.source, flags: expression.flags + 'g' } });
		this.worker.on('error', error => this.fail(error));
		this.worker.on('exit', () => this.fail(new Error('Search worker stopped.')));
	}

	private fail(error: Error) {
		this.failure = error;
		this.rejectBatch?.(error);
	}

	public async scan(records: RecordFields[]): Promise<FindCommitMatch[]> {
		if (this.failure) throw this.failure;
		if (this.signal?.aborted) throw new Error('Cancelled');
		const abort = () => this.fail(new Error('Cancelled'));
		this.signal?.addEventListener('abort', abort);
		const timer = setTimeout(() => this.fail(new Error('Regular expression timed out. Try a simpler pattern.')), 1500);
		try {
			return await new Promise<FindCommitMatch[]>((resolve, reject) => {
				this.rejectBatch = reject;
				this.worker.once('message', resolve);
				this.worker.postMessage(records);
			});
		} finally {
			this.rejectBatch = null;
			this.signal?.removeEventListener('abort', abort);
			clearTimeout(timer);
		}
	}

	public dispose() {
		void this.worker.terminate();
	}
}

export async function findInLog(fields: AsyncIterable<string>, query: string, caseSensitive: boolean, regex: boolean,
	pathMatches: Set<string> | null, stashes: readonly GitStash[], signal?: AbortSignal): Promise<FindCommitMatch[]> {
	const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const expression = new RegExp(source, caseSensitive ? 'u' : 'iu');
	const prefix = /^[0-9a-f]{4,64}$/i.test(query) ? query.toLowerCase() : null;
	const positions = new Map<string, number | undefined>();
	for (const stash of stashes) {
		positions.set(stash.hash, undefined);
		positions.set(stash.baseHash, undefined);
	}
	let scanner: RegexScanner | undefined;
	const matches: FindCommitMatch[] = [], batch: RecordFields[] = [];
	let size = 0;
	const flush = async () => {
		if (!batch.length) return;
		if (regex) {
			if (!scanner) scanner = new RegexScanner(expression, signal);
			matches.push(...await scanner.scan(batch));
		} else {
			for (const record of batch) {
				if ((prefix && record.hash.startsWith(prefix)) || expression.test(record.message) ||
					(record.body && expression.test(record.body)) || (record.selector && expression.test(record.selector))) {
					matches.push({ hash: record.hash, count: record.count });
				}
			}
		}
		batch.length = size = 0;
	};
	try {
		let count = 0;
		const record: string[] = [];
		for await (const field of fields) {
			if (signal?.aborted) throw new Error('Cancelled');
			record.push(field);
			if (record.length < 3) continue;
			const hash = record[0].trim(), message = record[1], body = record[2];
			record.length = 0;
			count++;
			if (pathMatches && !pathMatches.delete(hash)) continue;
			if (positions.has(hash)) positions.set(hash, count);
			batch.push({ hash, message, body, count });
			size += message.length + body.length;
			if (size >= 131072 || batch.length >= 256) await flush();
		}
		if (record.length) throw new Error('Incomplete Git log record.');
		await flush();
		if (!stashes.length) return matches;
		const commits = matches.splice(0);
		for (const stash of [...stashes].sort((a, b) => b.date - a.date)) {
			const rank = positions.get(stash.hash) ?? positions.get(stash.baseHash);
			if (rank === undefined) continue;
			batch.push({ hash: stash.hash, count: rank, message: stash.message, selector: stash.selector.replace(/^refs\//, '') });
			if (batch.length >= 256) await flush();
		}
		await flush();
		const matchedStashes = new Set(matches.map(m => m.hash));
		for (const commit of commits) if (!matchedStashes.has(commit.hash)) matches.push(commit);
		return matches.sort((a, b) => a.count - b.count);
	} finally {
		scanner?.dispose();
	}
}
