import * as vscode from './mocks/vscode';
jest.mock('vscode', () => vscode, { virtual: true });
jest.mock('../src/askpass/askpassManager');
jest.mock('../src/logger');

import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConfigurationChangeEvent } from 'vscode';
import { DataSource } from '../src/dataSource';
import { Logger } from '../src/logger';
import { CommitOrdering } from '../src/types';
import { GitExecutable } from '../src/utils';
import { EventEmitter } from '../src/utils/event';

describe('DataSource history in a repository with many branches', () => {
	const hiddenRef = 'refs/heads/main';
	const visibleRefs = Array.from({ length: 1200 }, (_, index) => `refs/heads/release/feature-with-descriptive-name-${index}`);
	let repo: string;
	let dataSource: DataSource;
	let visibleTip: string;
	let hiddenTip: string;
	const configChanges = new EventEmitter<ConfigurationChangeEvent>();
	const gitChanges = new EventEmitter<GitExecutable>();
	const git = (args: string[], input?: string) => cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8', input }).trim();

	beforeAll(() => {
		repo = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'git-graph-history-'));
		git(['init', '-q']);
		git(['symbolic-ref', 'HEAD', hiddenRef]);
		git(['config', 'user.name', 'Git Graph Test']);
		git(['config', 'user.email', 'git-graph@example.invalid']);
		git(['config', 'commit.gpgsign', 'false']);
		git(['config', 'core.autocrlf', 'false']);
		fs.writeFileSync(path.join(repo, 'tracked.txt'), 'visible\n');
		git(['add', 'tracked.txt']);
		git(['commit', '-qm', 'Visible commit']);
		visibleTip = git(['rev-parse', 'HEAD']);
		git(['update-ref', '--stdin'], visibleRefs.map((ref) => `create ${ref} ${visibleTip}\n`).join(''));
		fs.writeFileSync(path.join(repo, 'tracked.txt'), 'hidden\n');
		git(['commit', '-qam', 'Hidden commit']);
		hiddenTip = git(['rev-parse', 'HEAD']);
		const version = git(['--version']).split(' ')[2];
		dataSource = new DataSource({ path: 'git', version }, configChanges.subscribe, gitChanges.subscribe, new Logger());
	});

	afterAll(() => {
		dataSource?.dispose();
		configChanges.dispose();
		gitChanges.dispose();
		if (repo) fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
	});

	it.each([false, true])('Should load Show All with bounded Git arguments when a branch is hidden: %s', async (hideCurrent) => {
		const spawn = jest.spyOn(cp, 'spawn');
		try {
			const result = await dataSource.getCommits(repo, null, null, 10, false, false, false, false, CommitOrdering.Date, [], [], [], false, null, hideCurrent ? [hiddenRef] : [], hiddenRef, [hiddenRef, ...visibleRefs]);
			expect(result.error).toBe(null);
			expect(result.commits.map((commit) => commit.hash)).toEqual(hideCurrent ? [visibleTip] : [hiddenTip, visibleTip]);
			const logCalls = spawn.mock.calls.map((call) => call[1] as string[]).filter((args) => args.includes('log'));
			expect(logCalls).toHaveLength(1);
			expect(logCalls[0].join(' ').length).toBeLessThan(1000);
		} finally {
			spawn.mockRestore();
		}
	});

	it('Should combine streamed history roots with a path filter', async () => {
		const result = await dataSource.getCommits(repo, null, null, 10, false, false, false, false, CommitOrdering.Date, [], [], [], false, 'tracked.txt', [hiddenRef], hiddenRef, [hiddenRef, ...visibleRefs]);
		expect(result.error).toBe(null);
		expect(result.commits.map((commit) => [commit.hash, commit.isPathFilterMatch])).toEqual([[visibleTip, true]]);
	});
});
