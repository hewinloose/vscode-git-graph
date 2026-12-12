import * as vscode from './mocks/vscode';
jest.mock('vscode', () => vscode, { virtual: true });
jest.mock('../src/askpass/askpassManager');
jest.mock('../src/logger');

import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConfigurationChangeEvent } from 'vscode';
import { CommitsPage, CommitsQuery, DataSource, GIT_QUERY_CANCELLED_MSG } from '../src/dataSource';
import { Logger } from '../src/logger';
import { CommitOrdering, GitStash, RequestLoadCommits } from '../src/types';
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

describe('DataSource history search', () => {
	const scratchDir = process.env.PI_SCRATCH_DIR || os.tmpdir();
	let repo: string;
	let followRepo: string;
	let stashRepo: string;
	let dataSource: DataSource;
	const configChanges = new EventEmitter<ConfigurationChangeEvent>();
	const gitChanges = new EventEmitter<GitExecutable>();

	const git = (cwd: string, args: string[], env?: { [key: string]: string }, input?: string) => cp.execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		input,
		env: env ? Object.assign({}, process.env, env) : process.env
	}).trim();
	const identity = (author: string, date: number) => {
		const email = author.toLowerCase().replace(/[^a-z]+/g, '.') + '@example.invalid';
		const timestamp = date + ' +0000';
		return { GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: timestamp, GIT_COMMITTER_NAME: author, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: timestamp };
	};
	const commit = (cwd: string, message: string, date: number, author: string) => {
		git(cwd, ['add', '-A']);
		git(cwd, ['commit', '-qm', message], identity(author, date));
	};
	const emptyCommit = (cwd: string, message: string, date: number, author: string) => {
		git(cwd, ['commit', '--allow-empty', '-qm', message], identity(author, date));
	};
	const initRepo = (prefix: string) => {
		const dir = fs.mkdtempSync(path.join(scratchDir, prefix));
		git(dir, ['init', '-q']);
		git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
		git(dir, ['config', 'user.name', 'Alice Anderson']);
		git(dir, ['config', 'user.email', 'alice@example.invalid']);
		git(dir, ['config', 'commit.gpgsign', 'false']);
		git(dir, ['config', 'core.autocrlf', 'false']);
		return dir;
	};

	// Committer dates of the commits in `repo` (all distinct).
	const dates = [1600000000, 1600000100, 1600000200, 1600000300, 1600000400, 1600000500];
	const pagedCommits: string[] = [];

	// The commits of `stashRepo` that can only be found by their hash, and its stashes (0 = the most recent).
	let distantCommit: string;
	let stashes: string[] = [];

	beforeAll(() => {
		/* A repository with branches, tags, a rename, an author change and paths containing spaces */
		repo = initRepo('git-graph-search-');
		fs.mkdirSync(path.join(repo, 'src dir'));
		fs.writeFileSync(path.join(repo, 'src dir', 'one file.txt'), 'one\n');
		commit(repo, 'Alpha initial commit', dates[0], 'Alice Anderson');
		git(repo, ['tag', 'v1.0']);

		fs.writeFileSync(path.join(repo, 'src dir', 'one file.txt'), 'one two\n');
		commit(repo, 'Beta second commit', dates[1], 'Alice Anderson');

		git(repo, ['checkout', '-q', '-b', 'feature']);
		fs.writeFileSync(path.join(repo, 'src dir', 'one file.txt'), 'one two three\n');
		commit(repo, 'Delta feature only', dates[2], 'Alice Anderson');
		git(repo, ['checkout', '-q', 'main']);

		fs.writeFileSync(path.join(repo, 'other.txt'), 'other\n');
		commit(repo, 'Gamma by bob', dates[3], 'Bob Brown');

		git(repo, ['mv', 'src dir/one file.txt', 'src dir/two file.txt']);
		commit(repo, 'Epsilon rename', dates[4], 'Alice Anderson');

		fs.writeFileSync(path.join(repo, 'src dir', 'two file.txt'), 'one two three four\n');
		commit(repo, 'Fix [a.b]+ crash', dates[5], 'Alice Anderson');

		// 52 further commits on a separate branch, so that a search returns more than one page of results.
		git(repo, ['checkout', '-q', '-b', 'paged']);
		for (let i = 0; i < 52; i++) {
			emptyCommit(repo, 'Paged entry ' + i, dates[5] + i + 1, 'Alice Anderson');
			pagedCommits.push(git(repo, ['rev-parse', 'HEAD']));
		}
		git(repo, ['checkout', '-q', 'main']);

		/* A repository where the file is renamed in the middle of 53 revisions of history */
		followRepo = initRepo('git-graph-follow-');
		fs.writeFileSync(path.join(followRepo, 'old name.txt'), 'line 0\n');
		commit(followRepo, 'Version 0', 1500000000, 'Alice Anderson');
		fs.writeFileSync(path.join(followRepo, 'old name.txt'), 'line 0\nline 1\n');
		commit(followRepo, 'Version 1', 1500000100, 'Alice Anderson');
		git(followRepo, ['mv', 'old name.txt', 'new name.txt']);
		commit(followRepo, 'Rename to new name', 1500000200, 'Alice Anderson');
		for (let i = 0; i < 50; i++) {
			fs.appendFileSync(path.join(followRepo, 'new name.txt'), 'line ' + (i + 2) + '\n');
			commit(followRepo, 'Patch ' + i, 1500000300 + i * 100, 'Bob Brown');
		}

		/* A repository with stashes (which are not the only commits in the repository) and commits on another branch */
		stashRepo = initRepo('git-graph-stashes-');
		fs.writeFileSync(path.join(stashRepo, 'tracked.txt'), 'line 0\n');
		commit(stashRepo, 'Alpha root commit', 1550000000, 'Alice Anderson');
		git(stashRepo, ['checkout', '-q', '-b', 'distant']);
		fs.writeFileSync(path.join(stashRepo, 'distant.txt'), 'distant\n');
		commit(stashRepo, 'Distant branch commit', 1550000100, 'Alice Anderson');
		distantCommit = git(stashRepo, ['rev-parse', 'HEAD']);
		git(stashRepo, ['checkout', '-q', 'main']);
		fs.writeFileSync(path.join(stashRepo, 'tracked.txt'), 'line 0\nline 1\n');
		commit(stashRepo, 'Handle abc1 case', 1550000200, 'Alice Anderson');
		// Two stashes, so that the older stash isn't the most recent one.
		fs.appendFileSync(path.join(stashRepo, 'tracked.txt'), 'stashed one\n');
		git(stashRepo, ['stash', 'push', '-q', '-m', 'First stashed work']);
		fs.appendFileSync(path.join(stashRepo, 'tracked.txt'), 'stashed two\n');
		git(stashRepo, ['stash', 'push', '-q', '-m', 'Second stashed work']);
		stashes = [git(stashRepo, ['rev-parse', 'stash@{0}']), git(stashRepo, ['rev-parse', 'stash@{1}'])];

		const version = git(followRepo, ['--version']).split(' ')[2];
		dataSource = new DataSource({ path: 'git', version }, configChanges.subscribe, gitChanges.subscribe, new Logger());
	});

	afterAll(() => {
		dataSource?.dispose();
		configChanges.dispose();
		gitChanges.dispose();
		if (repo) fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
		if (followRepo) fs.rmSync(followRepo, { recursive: true, force: true, maxRetries: 5 });
		if (stashRepo) fs.rmSync(stashRepo, { recursive: true, force: true, maxRetries: 5 });
	});

	it('Should search the whole repository (including HEAD) for a literal keyword in the commit message', async () => {
		const result = await dataSource.searchHistory(repo, 'commit', '', 0, null);
		expect(result.error).toBeNull();
		expect(result.more).toBe(false);
		expect(result.entries.map((entry) => entry.message)).toEqual(['Beta second commit', 'Alpha initial commit']);
		expect(result.entries[0]).toEqual({
			hash: expect.any(String),
			message: 'Beta second commit',
			author: 'Alice Anderson',
			date: dates[1],
			path: null
		});
	});

	it('Should search commits that are only reachable from another branch or a tag', async () => {
		const result = await dataSource.searchHistory(repo, 'feature', '', 0, null);
		expect(result.error).toBeNull();
		expect(result.entries.map((entry) => entry.message)).toEqual(['Delta feature only']);
	});

	it('Should match the keyword literally and case-insensitively', async () => {
		const literally = await dataSource.searchHistory(repo, '[a.b]+', '', 0, null);
		expect(literally.error).toBeNull();
		expect(literally.entries.map((entry) => entry.message)).toEqual(['Fix [a.b]+ crash']);

		const caseInsensitive = await dataSource.searchHistory(repo, 'BETA', '', 0, null);
		expect(caseInsensitive.error).toBeNull();
		expect(caseInsensitive.entries.map((entry) => entry.message)).toEqual(['Beta second commit']);
	});

	it('Should not match the author, branch, tag or path of a commit', async () => {
		// The author, the branch and the tag aren't searched, so only the commit whose message contains `bob` matches.
		const byMessage = await dataSource.searchHistory(repo, 'bob', '', 0, null);
		expect(byMessage.entries.map((entry) => [entry.message, entry.author])).toEqual([['Gamma by bob', 'Bob Brown']]);

		// `Alice Anderson` is the author of most of the commits, but no commit message contains it.
		expect((await dataSource.searchHistory(repo, 'Alice', '', 0, null)).entries).toEqual([]);
		// The tag `v1.0` isn't searched.
		expect((await dataSource.searchHistory(repo, 'v1.0', '', 0, null)).entries).toEqual([]);
		// The path of a file isn't searched.
		expect((await dataSource.searchHistory(repo, 'src dir/one file.txt', '', 0, null)).entries).toEqual([]);
	});

	it('Should ignore the path of a request that searches the whole repository', async () => {
		const withoutPath = await dataSource.searchHistory(repo, 'commit', '', 0, null);
		const withPath = await dataSource.searchHistory(repo, 'commit', 'src dir/one file.txt', 0, null);
		expect(withPath.error).toBeNull();
		expect(withPath.entries).toEqual(withoutPath.entries);
		expect(withPath.entries.every((entry) => entry.path === null)).toBe(true);
	});

	it('Should return no entries when nothing in the repository matches', async () => {
		const result = await dataSource.searchHistory(repo, 'no commit has this message', '', 0, null);
		expect(result.error).toBeNull();
		expect(result.entries).toEqual([]);
		expect(result.more).toBe(false);
	});

	it('Should page the search results', async () => {
		const page1 = await dataSource.searchHistory(repo, 'Paged entry', '', 0, null);
		expect(page1.error).toBeNull();
		expect(page1.entries).toHaveLength(50);
		expect(page1.entries[0].message).toBe('Paged entry 51');
		expect(page1.more).toBe(true);

		const page2 = await dataSource.searchHistory(repo, 'Paged entry', '', 50, null);
		expect(page2.error).toBeNull();
		expect(page2.entries.map((entry) => entry.message)).toEqual(['Paged entry 1', 'Paged entry 0']);
		expect(page2.more).toBe(false);

		const hashes = [...page1.entries, ...page2.entries].map((entry) => entry.hash);
		expect(new Set(hashes).size).toBe(52);
		expect(hashes.slice(50)).toEqual([pagedCommits[1], pagedCommits[0]]);
	});

	it('Should reject an unsafe or unsupported revision to follow', async () => {
		const result = await dataSource.searchHistory(repo, '', 'src dir/one file.txt', 0, 'HEAD~1');
		expect(result.entries).toEqual([]);
		expect(result.more).toBe(false);
		expect(result.error).toContain('is not a commit hash or "HEAD"');
	});

	it('Should reject following a file without a path', async () => {
		const result = await dataSource.searchHistory(repo, '', '', 0, 'HEAD');
		expect(result.entries).toEqual([]);
		expect(result.error).toContain('no path was provided');
	});

	it('Should follow a file from HEAD across a rename, with the correct path for each revision', async () => {
		const page1 = await dataSource.searchHistory(followRepo, '', 'new name.txt', 0, 'HEAD');
		expect(page1.error).toBeNull();
		expect(page1.entries).toHaveLength(50);
		expect(page1.more).toBe(true);
		expect(page1.entries[0].hash).toBe(git(followRepo, ['rev-parse', 'HEAD']));
		expect(page1.entries.every((entry) => entry.path === 'new name.txt')).toBe(true);

		// The rename is the first entry of the second page: the paths of the revisions must be unchanged by the page
		// boundary, with each older revision reporting the path that the file had at that revision.
		const page2 = await dataSource.searchHistory(followRepo, '', 'new name.txt', 50, 'HEAD');
		expect(page2.error).toBeNull();
		expect(page2.entries.map((entry) => [entry.message, entry.path])).toEqual([
			['Rename to new name', 'new name.txt'],
			['Version 1', 'old name.txt'],
			['Version 0', 'old name.txt']
		]);
		expect(page2.more).toBe(false);

		const hashes = [...page1.entries, ...page2.entries].map((entry) => entry.hash);
		expect(new Set(hashes).size).toBe(53);
	});

	it('Should follow a file from a specific revision', async () => {
		const result = await dataSource.searchHistory(followRepo, '', 'new name.txt', 0, git(followRepo, ['rev-parse', 'HEAD~50']));
		expect(result.error).toBeNull();
		expect(result.entries.map((entry) => [entry.message, entry.path])).toEqual([
			['Rename to new name', 'new name.txt'],
			['Version 1', 'old name.txt'],
			['Version 0', 'old name.txt']
		]);
		expect(result.more).toBe(false);
	});

	it('Should apply the keyword filter to a followed file without breaking rename tracking', async () => {
		const byMessage = await dataSource.searchHistory(followRepo, 'version', 'new name.txt', 0, 'HEAD');
		expect(byMessage.error).toBeNull();
		expect(byMessage.entries.map((entry) => [entry.message, entry.path])).toEqual([
			['Version 1', 'old name.txt'],
			['Version 0', 'old name.txt']
		]);
		expect(byMessage.more).toBe(false);

		// A revision can also be matched by the prefix of its hash (in any case).
		const renameHash = git(followRepo, ['rev-parse', 'HEAD~50']).substring(0, 8).toUpperCase();
		const byHash = await dataSource.searchHistory(followRepo, renameHash, 'new name.txt', 0, 'HEAD');
		expect(byHash.error).toBeNull();
		expect(byHash.entries.map((entry) => entry.message)).toEqual(['Rename to new name']);
	});

	it('Should match stashes by their selector, message and hash, including those that are not the most recent', async () => {
		const bySelector = await dataSource.searchHistory(stashRepo, 'stash@{1}', '', 0, null);
		expect(bySelector.error).toBeNull();
		expect(bySelector.entries).toHaveLength(1);
		expect(bySelector.entries[0]).toEqual({
			hash: stashes[1],
			message: 'On main: First stashed work',
			author: 'Alice Anderson',
			date: expect.any(Number),
			path: null,
			stashSelector: 'stash@{1}'
		});

		const byMessage = await dataSource.searchHistory(stashRepo, 'FIRST stashed', '', 0, null);
		expect(byMessage.error).toBeNull();
		expect(byMessage.entries.map((entry) => [entry.hash, entry.stashSelector])).toEqual([[stashes[1], 'stash@{1}']]);
	});

	it('Should prioritise the commits and stashes that match the hash of the query, without duplicating them', async () => {
		// A stash that is matched by its hash is reported once, as a stash.
		const stashPrefix = stashes[1].substring(0, 8);
		const byStashHash = await dataSource.searchHistory(stashRepo, stashPrefix, '', 0, null);
		expect(byStashHash.error).toBeNull();
		expect(byStashHash.entries.map((entry) => [entry.hash, entry.stashSelector])).toEqual([[stashes[1], 'stash@{1}']]);

		// A commit that isn't reachable from HEAD is found by the prefix of its hash (in any case).
		const distantPrefix = distantCommit.substring(0, 7).toUpperCase();
		const byDistantHash = await dataSource.searchHistory(stashRepo, distantPrefix, '', 0, null);
		expect(byDistantHash.error).toBeNull();
		expect(byDistantHash.entries.map((entry) => [entry.hash, entry.message])).toEqual([[distantCommit, 'Distant branch commit']]);

		// The whole hash is the most precise match, so it is reported before the other matches.
		const byWholeHash = await dataSource.searchHistory(stashRepo, distantCommit, '', 0, null);
		expect(byWholeHash.error).toBeNull();
		expect(byWholeHash.entries[0].hash).toBe(distantCommit);
	});

	it('Should match a short hexadecimal keyword in the messages as well as in the hashes', async () => {
		const result = await dataSource.searchHistory(stashRepo, 'abc1', '', 0, null);
		expect(result.error).toBeNull();
		expect(result.entries.map((entry) => entry.message)).toContain('Handle abc1 case');
	});

	it('Should report the stashes before the commits when no keyword is provided', async () => {
		const result = await dataSource.searchHistory(stashRepo, '', '', 0, null);
		expect(result.error).toBeNull();
		expect(result.entries.slice(0, 2).map((entry) => [entry.hash, entry.stashSelector])).toEqual([
			[stashes[0], 'stash@{0}'],
			[stashes[1], 'stash@{1}']
		]);
		expect(result.entries.slice(2).map((entry) => entry.message)).toEqual(['Handle abc1 case', 'Distant branch commit', 'Alpha root commit']);
		expect(result.entries.every((entry) => entry.path === null)).toBe(true);
	});
});

describe('DataSource incremental commit loading', () => {
	const scratchDir = process.env.PI_SCRATCH_DIR || os.tmpdir();
	let repo: string;
	let mutatedRepo: string;
	let dataSource: DataSource;
	const configChanges = new EventEmitter<ConfigurationChangeEvent>();
	const gitChanges = new EventEmitter<GitExecutable>();

	const git = (cwd: string, args: string[], env?: { [key: string]: string }) => cp.execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		env: env ? Object.assign({}, process.env, env) : process.env
	}).trim();
	const identity = (date: number) => ({ GIT_AUTHOR_DATE: date + ' +0000', GIT_COMMITTER_DATE: date + ' +0000' });

	// A linear history, where every commit has a distinct committer date (so that the ordering is deterministic).
	let repoCommits: string[] = [];
	let mutatedRepoCommits: string[] = [];
	const initRepo = (prefix: string, numCommits: number) => {
		const dir = fs.mkdtempSync(path.join(scratchDir, prefix));
		git(dir, ['init', '-q']);
		git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
		git(dir, ['config', 'user.name', 'Git Graph Test']);
		git(dir, ['config', 'user.email', 'git-graph@example.invalid']);
		git(dir, ['config', 'commit.gpgsign', 'false']);
		git(dir, ['config', 'core.autocrlf', 'false']);
		const commits: string[] = [];
		for (let i = 0; i < numCommits; i++) {
			fs.writeFileSync(path.join(dir, 'tracked.txt'), 'line ' + i + '\n');
			git(dir, ['add', 'tracked.txt']);
			git(dir, ['commit', '-qm', 'Commit ' + i], identity(1600000000 + i * 100));
			commits.push(git(dir, ['rev-parse', 'HEAD']));
		}
		return { dir, commits };
	};

	const query = (maxCommits: number, overrides: Partial<CommitsQuery> = {}): CommitsQuery => ({
		repo: repo,
		branches: ['main'],
		authors: null,
		maxCommits: maxCommits,
		showTags: false,
		showRemoteBranches: false,
		includeCommitsMentionedByReflogs: false,
		onlyFollowFirstParent: false,
		commitOrdering: CommitOrdering.Date,
		remotes: [],
		hideRemotes: [],
		stashes: [],
		simplifyByDecoration: false,
		pathFilter: null,
		hideBranches: [],
		headBranch: 'main',
		branchRefs: null,
		...overrides
	});

	beforeAll(() => {
		const main = initRepo('git-graph-incremental-', 30);
		repo = main.dir;
		repoCommits = main.commits;
		const mutated = initRepo('git-graph-incremental-mutated-', 12);
		mutatedRepo = mutated.dir;
		mutatedRepoCommits = mutated.commits;
		// A stash, so that a page loaded with stashes is covered by the incremental tests below.
		fs.appendFileSync(path.join(mutatedRepo, 'tracked.txt'), 'stashed\n');
		git(mutatedRepo, ['stash', 'push', '-q', '-m', 'Stashed changes']);

		const version = git(repo, ['--version']).split(' ')[2];
		dataSource = new DataSource({ path: 'git', version }, configChanges.subscribe, gitChanges.subscribe, new Logger());
	});

	afterAll(() => {
		dataSource?.dispose();
		configChanges.dispose();
		gitChanges.dispose();
		if (repo) fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
		if (mutatedRepo) fs.rmSync(mutatedRepo, { recursive: true, force: true, maxRetries: 5 });
	});

	it('Should append the next page with an incremental Git query, and match the result of a full load', async () => {
		const first = await dataSource.getCommitsPage(query(10));
		expect(first.error).toBeNull();
		expect(first.isDelta).toBe(false);
		expect(first.staleReason).toBeNull();
		expect(first.commits.map((commit) => commit.hash)).toEqual([...repoCommits].reverse().slice(0, 10));
		expect(first.moreCommitsAvailable).toBe(true);
		expect(first.page!.appendable).toBe(true);
		expect(first.page!.count).toBe(10);
		expect(first.page!.boundaryHash).toBe(repoCommits[repoCommits.length - 10]);

		const spawn = jest.spyOn(cp, 'spawn');
		let second: CommitsPage;
		try {
			second = await dataSource.getCommitsPage(query(15), first.page);
			const incrementalCalls = spawn.mock.calls.map((call) => call[1] as string[]).filter((args) => args.some((arg) => arg.startsWith('--skip=')));
			expect(incrementalCalls).toHaveLength(1);
			expect(incrementalCalls[0]).toContain('--skip=9');
			expect(incrementalCalls[0]).toContain('--max-count=7');
		} finally {
			spawn.mockRestore();
		}

		expect(second.error).toBeNull();
		expect(second.isDelta).toBe(true);
		expect(second.staleReason).toBeNull();
		expect(second.commits).toHaveLength(5);
		expect(second.moreCommitsAvailable).toBe(true);
		expect(second.page!.count).toBe(15);

		// The appended page must produce exactly the same list as loading the whole window from scratch.
		const full = await dataSource.getCommitsPage(query(15));
		expect(full.isDelta).toBe(false);
		expect(full.commits).toHaveLength(15);
		expect([...first.commits, ...second.commits]).toEqual(full.commits);
		expect(new Set([...first.commits, ...second.commits].map((commit) => commit.hash)).size).toBe(15);
	});

	it('Should append up to the end of the history without duplicating commits', async () => {
		const first = await dataSource.getCommitsPage(query(25));
		expect(first.moreCommitsAvailable).toBe(true);

		const second = await dataSource.getCommitsPage(query(40), first.page);
		expect(second.isDelta).toBe(true);
		expect(second.commits).toHaveLength(5);
		expect(second.moreCommitsAvailable).toBe(false);
		expect(second.page!.appendable).toBe(false);

		const hashes = [...first.commits, ...second.commits].map((commit) => commit.hash);
		expect(hashes).toEqual([...repoCommits].reverse());
		expect(new Set(hashes).size).toBe(30);
	});

	it('Should load the entire window when the query changed', async () => {
		const first = await dataSource.getCommitsPage(query(10));
		const second = await dataSource.getCommitsPage(query(15, { showTags: true }), first.page);
		expect(second.isDelta).toBe(false);
		expect(second.staleReason).toBe('the query changed');
		expect(second.commits).toHaveLength(15);
	});

	it('Shouldn\'t append to a page that has a path filter, stashes or reflogs', async () => {
		const pathFiltered = await dataSource.getCommitsPage(query(10, { pathFilter: 'tracked.txt' }));
		expect(pathFiltered.error).toBeNull();
		expect(pathFiltered.page!.appendable).toBe(false);
		expect(pathFiltered.page!.unsafeReason).toBe('a path filter is applied');
		const appendedToPathFiltered = await dataSource.getCommitsPage(query(15, { pathFilter: 'tracked.txt' }), pathFiltered.page);
		expect(appendedToPathFiltered.isDelta).toBe(false);
		expect(appendedToPathFiltered.staleReason).toContain('path filter');

		const withReflogs = await dataSource.getCommitsPage(query(10, { includeCommitsMentionedByReflogs: true }));
		expect(withReflogs.page!.appendable).toBe(false);
		expect(withReflogs.page!.unsafeReason).toBe('commits mentioned by reflogs are included');

		const stashHash = git(mutatedRepo, ['rev-parse', 'refs/stash']);
		const withStashes = await dataSource.getCommitsPage(query(10, {
			repo: mutatedRepo,
			stashes: [{
				selector: 'stash@{0}',
				baseHash: git(mutatedRepo, ['rev-parse', 'refs/stash^']),
				untrackedFilesHash: null,
				hash: stashHash,
				author: 'Git Graph Test',
				email: 'git-graph@example.invalid',
				date: Number(git(mutatedRepo, ['show', '-s', '--format=%ct', stashHash])),
				message: 'Stashed changes'
			}]
		}));
		expect(withStashes.page!.appendable).toBe(false);
		expect(withStashes.page!.unsafeReason).toBe('the repository has stashes');
	});

	it('Should load the entire window when the repository has uncommitted changes', async () => {
		const first = await dataSource.getCommitsPage(query(10, { repo: mutatedRepo }));
		expect(first.page!.appendable).toBe(true);

		fs.writeFileSync(path.join(mutatedRepo, 'untracked.txt'), 'uncommitted\n');
		try {
			const second = await dataSource.getCommitsPage(query(15, { repo: mutatedRepo }), first.page);
			expect(second.isDelta).toBe(false);
			expect(second.staleReason).toBe('the repository has uncommitted changes');
			expect(second.commits).toHaveLength(13);
			// The uncommitted changes are shown as the first commit of the list (as for a full load)
			expect(second.commits[0].message).toContain('Uncommitted Changes');
		} finally {
			fs.rmSync(path.join(mutatedRepo, 'untracked.txt'), { force: true });
		}
	});

	it('Should load the entire window when the references changed', async () => {
		const first = await dataSource.getCommitsPage(query(10, { repo: mutatedRepo }));
		expect(first.page!.appendable).toBe(true);

		fs.writeFileSync(path.join(mutatedRepo, 'tracked.txt'), 'new tip\n');
		git(mutatedRepo, ['add', 'tracked.txt']);
		git(mutatedRepo, ['commit', '-qm', 'New tip'], identity(1900000000));
		const newTip = git(mutatedRepo, ['rev-parse', 'HEAD']);
		mutatedRepoCommits.push(newTip);

		const second = await dataSource.getCommitsPage(query(15, { repo: mutatedRepo }), first.page);
		expect(second.isDelta).toBe(false);
		expect(second.staleReason).toBe('the references changed');
		expect(second.commits).toHaveLength(13);
		expect(second.commits[0].hash).toBe(newTip);
	});

	it('Should terminate the Git subprocesses of a cancelled commits query', async () => {
		const spawn = jest.spyOn(cp, 'spawn');
		try {
			const abortController = new AbortController();
			const promise = dataSource.getCommitsPage(query(10, { signal: abortController.signal }));
			abortController.abort();
			await expect(promise).rejects.toBe(GIT_QUERY_CANCELLED_MSG);
			const children = spawn.mock.results.map((result) => result.value as cp.ChildProcess);
			expect(children.length).toBeGreaterThan(0);
			expect(children.every((child) => child.killed)).toBe(true);

			// A query that is already cancelled doesn't spawn Git at all.
			const abortedController = new AbortController();
			abortedController.abort();
			await expect(dataSource.getCommitsPage(query(10, { signal: abortedController.signal }))).rejects.toBe(GIT_QUERY_CANCELLED_MSG);
		} finally {
			spawn.mockRestore();
		}
	});

	it('Should terminate the Git subprocess of a cancelled history search', async () => {
		const spawn = jest.spyOn(cp, 'spawn');
		try {
			const abortController = new AbortController();
			const promise = dataSource.searchHistory(repo, '', '', 0, null, abortController.signal);
			abortController.abort();
			await expect(promise).rejects.toBe(GIT_QUERY_CANCELLED_MSG);
			const children = spawn.mock.results.map((result) => result.value as cp.ChildProcess);
			expect(children.length).toBeGreaterThan(0);
			expect(children.every((child) => child.killed)).toBe(true);
		} finally {
			spawn.mockRestore();
		}
	});
});

describe('DataSource tracked file paths (paths autocomplete)', () => {
	const scratchDir = process.env.PI_SCRATCH_DIR || os.tmpdir();
	let repo: string;
	let dataSource: DataSource;
	const configChanges = new EventEmitter<ConfigurationChangeEvent>();
	const gitChanges = new EventEmitter<GitExecutable>();

	const git = (cwd: string, args: string[]) => cp.execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

	// The paths are written with forward slashes, as Git reports them (regardless of the platform).
	const trackedFiles = [
		'README.md',
		'src/index.ts',
		'src/util/helper.ts',
		'src dir/one file.txt',
		'src dir/a #hash [square] & ampersand.txt',
		'src dir/nested/deep file.txt',
		'-dash file.txt',
		'unicode-café-文件.txt'
	];

	beforeAll(() => {
		repo = fs.mkdtempSync(path.join(scratchDir, 'git-graph-paths-'));
		git(repo, ['init', '-q']);
		git(repo, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
		git(repo, ['config', 'user.name', 'Git Graph Test']);
		git(repo, ['config', 'user.email', 'git-graph@example.invalid']);
		git(repo, ['config', 'commit.gpgsign', 'false']);
		git(repo, ['config', 'core.autocrlf', 'false']);
		for (const file of trackedFiles) {
			const absolutePath = path.join(repo, ...file.split('/'));
			fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
			fs.writeFileSync(absolutePath, file + '\n');
		}
		git(repo, ['add', '--', ...trackedFiles]);
		git(repo, ['commit', '-qm', 'Add the tracked files']);
		// An untracked file, which isn't a tracked file of the repository.
		fs.writeFileSync(path.join(repo, 'untracked.txt'), 'untracked\n');
		const version = git(repo, ['--version']).split(' ')[2];
		dataSource = new DataSource({ path: 'git', version }, configChanges.subscribe, gitChanges.subscribe, new Logger());
	});

	afterAll(() => {
		dataSource?.dispose();
		configChanges.dispose();
		gitChanges.dispose();
		if (repo) fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
	});

	it('Should return the repo-relative paths of the tracked files, and never directories', async () => {
		const result = await dataSource.getTrackedFilePaths(repo);
		expect(result.error).toBeNull();
		expect(new Set(result.paths)).toEqual(new Set(trackedFiles));
		expect(result.paths).not.toContain('untracked.txt');
		// The folders ("src", "src dir" and "src dir/nested") are derived from the file paths by the Webview.
		expect(result.paths.filter((filePath) => filePath.endsWith('/'))).toEqual([]);
		expect(result.paths.filter((filePath) => trackedFiles.indexOf(filePath) === -1)).toEqual([]);
	});

	it('Should return paths containing special characters verbatim', async () => {
		const result = await dataSource.getTrackedFilePaths(repo);
		expect(result.error).toBeNull();
		expect(result.paths).toContain('src dir/one file.txt');
		expect(result.paths).toContain('src dir/a #hash [square] & ampersand.txt');
		expect(result.paths).toContain('-dash file.txt');
		expect(result.paths).toContain('unicode-café-文件.txt');
	});

	it('Should run a single `git ls-files -z --cached` query per request', async () => {
		const spawn = jest.spyOn(cp, 'spawn');
		try {
			const result = await dataSource.getTrackedFilePaths(repo);
			expect(result.error).toBeNull();
			expect(spawn.mock.calls.map((call) => call[1])).toStrictEqual([['ls-files', '-z', '--cached']]);
		} finally {
			spawn.mockRestore();
		}
	});

	it('Should return the error when the tracked files cannot be read', async () => {
		const missingRepo = path.join(scratchDir, 'git-graph-paths-does-not-exist');
		const result = await dataSource.getTrackedFilePaths(missingRepo);
		expect(result.paths).toEqual([]);
		expect(result.error).toEqual(expect.any(String));
		expect(result.error).not.toBe('');
	});
});

describe('DataSource find commits', () => {
	// Creating the repository and matching the history both spawn many Git processes, which are slower on Windows.
	jest.setTimeout(120000);
	const scratchDir = process.env.PI_SCRATCH_DIR || os.tmpdir();
	let repo: string;
	let dataSource: DataSource;
	let stashes: GitStash[];
	const configChanges = new EventEmitter<ConfigurationChangeEvent>();
	const gitChanges = new EventEmitter<GitExecutable>();

	const git = (cwd: string, args: string[], env?: { [key: string]: string }) => cp.execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		env: env ? Object.assign({}, process.env, env) : process.env
	}).trim();
	const identity = (author: string, date: number) => {
		const email = author.toLowerCase().replace(/[^a-z]+/g, '.') + '@example.invalid';
		const timestamp = date + ' +0000';
		return { GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: timestamp, GIT_COMMITTER_NAME: author, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: timestamp };
	};
	const commit = (subject: string, date: number, author: string, body?: string) => {
		git(repo, ['add', '-A']);
		git(repo, body === undefined ? ['commit', '-qm', subject] : ['commit', '-q', '-m', subject, '-m', body], identity(author, date));
		return git(repo, ['rev-parse', 'HEAD']);
	};
	const emptyCommit = (subject: string, date: number, author: string) => {
		git(repo, ['commit', '--allow-empty', '-qm', subject], identity(author, date));
		return git(repo, ['rev-parse', 'HEAD']);
	};
	const merge = (branch: string, subject: string, date: number, author: string) => {
		git(repo, ['merge', '--no-ff', '-q', branch, '-m', subject], identity(author, date));
		return git(repo, ['rev-parse', 'HEAD']);
	};

	// The commits of the history, and the two stashes that are based on `stashBase`.
	let alpha: string, bravo: string, charlie: string, delta: string, echo: string, foxtrot: string, golf: string;
	let postStash: string[], stashBase: string, firstStash: string, secondStash: string;

	// The graph query that the Webview sends, where the commits are loaded from all of the branches of the repository.
	const graphQuery = (overrides: Partial<RequestLoadCommits> = {}): RequestLoadCommits => ({
		command: 'loadCommits',
		repo: repo,
		refreshId: 1,
		branches: null,
		authors: null,
		maxCommits: 5,
		showTags: false,
		showRemoteBranches: false,
		simplifyByDecoration: false,
		includeCommitsMentionedByReflogs: false,
		onlyFollowFirstParent: false,
		commitOrdering: CommitOrdering.Date,
		remotes: [],
		hideRemotes: [],
		hideBranches: [],
		headBranch: 'main',
		// The references of all of the branches, as the Webview sends them (the equivalent of `git log --branches`).
		branchRefs: ['refs/heads/main', 'refs/heads/side', 'refs/heads/hidden'],
		stashes: stashes,
		pathFilter: null,
		...overrides
	});

	// The commits of the history in the order of the graph, as Git returns them (`--branches` is the default query
	// of the graph, and is the equivalent of loading all of the local branches).
	const logHashes = (args: string[] = ['--branches']) => git(repo, ['log', '--format=%H', '--date-order', ...args]).split('\n');
	// The one-based rank of a commit in the Git log records of the graph, which is the number of commits that the
	// graph must load for the commit to be displayed.
	const rankOf = (hash: string, args?: string[]) => logHashes(args).indexOf(hash) + 1;

	beforeAll(async () => {
		repo = fs.mkdtempSync(path.join(scratchDir, 'git-graph-find-'));
		git(repo, ['init', '-q']);
		git(repo, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
		git(repo, ['config', 'user.name', 'Alice Anderson']);
		git(repo, ['config', 'user.email', 'alice@example.invalid']);
		git(repo, ['config', 'commit.gpgsign', 'false']);
		git(repo, ['config', 'core.autocrlf', 'false']);

		fs.writeFileSync(path.join(repo, 'a.txt'), 'line 0\n');
		alpha = commit('Alpha root commit', 1700000000, 'Alice Anderson');
		git(repo, ['tag', 'v1.0']);

		fs.writeFileSync(path.join(repo, 'a.txt'), 'line 1\n');
		bravo = commit('Bravo second commit', 1700000100, 'Alice Anderson', 'Body line about needle');

		git(repo, ['checkout', '-q', '-b', 'side']);
		fs.writeFileSync(path.join(repo, 'side.txt'), 'side\n');
		charlie = commit('Charlie side commit', 1700000200, 'Bob Brown');
		git(repo, ['checkout', '-q', 'main']);

		fs.writeFileSync(path.join(repo, 'main.txt'), 'main\n');
		delta = commit('Delta main commit', 1700000300, 'Alice Anderson');

		git(repo, ['checkout', '-q', '-b', 'hidden']);
		fs.writeFileSync(path.join(repo, 'hidden.txt'), 'hidden\n');
		echo = commit('Echo hidden commit', 1700000400, 'Bob Brown');
		git(repo, ['checkout', '-q', 'main']);

		fs.writeFileSync(path.join(repo, 'a.txt'), 'line 2\n');
		foxtrot = commit('Foxtrot main commit', 1700000500, 'Alice Anderson');
		golf = merge('side', 'Golf merge commit', 1700000600, 'Alice Anderson');

		fs.writeFileSync(path.join(repo, 'filler.txt'), 'filler 0\n');
		commit('Filler entry 0', 1700000700, 'Alice Anderson');
		for (let i = 1; i < 40; i++) {
			emptyCommit('Filler entry ' + i, 1700000700 + i * 100, 'Alice Anderson');
		}
		stashBase = git(repo, ['rev-parse', 'HEAD']);

		// Two stashes that are based on the same commit, which is no longer the tip of the history afterwards.
		fs.writeFileSync(path.join(repo, 'filler.txt'), 'stashed one\n');
		git(repo, ['stash', 'push', '-q', '-m', 'First stashed work']);
		fs.writeFileSync(path.join(repo, 'filler.txt'), 'stashed two\n');
		git(repo, ['stash', 'push', '-q', '-m', 'Second stashed work']);
		firstStash = git(repo, ['rev-parse', 'stash@{1}']);
		secondStash = git(repo, ['rev-parse', 'stash@{0}']);

		// Further commits, which only modify another file (so that HEAD doesn't match a path filter of `a.txt`,
		// and is displayed as a context commit of the graph).
		postStash = [];
		for (let i = 0; i < 3; i++) {
			fs.writeFileSync(path.join(repo, 'other.txt'), 'other ' + i + '\n');
			postStash.push(commit('Post stash commit ' + i, 1700005000 + i * 100, 'Bob Brown'));
		}

		// Uncommitted changes, which a "Find" query mustn't query.
		fs.writeFileSync(path.join(repo, 'untracked.txt'), 'untracked\n');

		const version = git(repo, ['--version']).split(' ')[2];
		dataSource = new DataSource({ path: 'git', version }, configChanges.subscribe, gitChanges.subscribe, new Logger());
		stashes = (await dataSource.getRepoInfo(repo, true, true, [])).stashes;
	}, 120000);

	afterAll(() => {
		dataSource?.dispose();
		configChanges.dispose();
		gitChanges.dispose();
		if (repo) fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
	});

	it('Should search the complete history in the order of the graph, with the one-based rank of each match', async () => {
		const result = await dataSource.findCommits(graphQuery({ maxCommits: 5 }), 'commit', false, false);
		expect(result.error).toBeNull();
		// Every commit of the history is searched (not only the 5 commits that the graph displays), and the matches
		// that follow the displayed page are reported with the rank that must be loaded for them to be displayed.
		expect(result.matches).toEqual([
			{ hash: postStash[2], count: 1 },
			{ hash: postStash[1], count: 2 },
			{ hash: postStash[0], count: 3 },
			{ hash: golf, count: 44 },
			{ hash: foxtrot, count: 45 },
			{ hash: echo, count: 46 },
			{ hash: delta, count: 47 },
			{ hash: charlie, count: 48 },
			{ hash: bravo, count: 49 },
			{ hash: alpha, count: 50 }
		]);
		// The rank of the oldest commit is the size of the complete history of the graph.
		expect(logHashes()).toHaveLength(50);
	});

	it('Should honour the Branches and Authors filters of the graph', async () => {
		// `Echo hidden commit` is only reachable from the branch that is hidden (it isn't merged into `main`).
		const mainOnly = await dataSource.findCommits(graphQuery({ branches: ['main'] }), 'Echo', false, false);
		expect(mainOnly.error).toBeNull();
		expect(mainOnly.matches).toEqual([]);

		const allBranches = await dataSource.findCommits(graphQuery(), 'Echo', false, false);
		expect(allBranches.matches).toEqual([{ hash: echo, count: rankOf(echo) }]);

		const byAuthor = await dataSource.findCommits(graphQuery({ authors: ['Bob Brown'] }), 'commit', false, false);
		const expected = [postStash[2], postStash[1], postStash[0], echo, charlie];
		expect(byAuthor.matches.map((match) => match.hash)).toEqual(expected);
		// The Authors filter also limits the history that the graph displays, so the ranks are those of the history
		// that only contains the commits of the author.
		expect(byAuthor.matches.map((match) => match.count)).toEqual([1, 2, 3, 4, 5]);
	});

	it('Should exclude the branches that the graph hides, and use the references that it passes on stdin', async () => {
		const refs = ['refs/heads/main', 'refs/heads/side', 'refs/heads/hidden'];
		const shown = await dataSource.findCommits(graphQuery({ branchRefs: refs }), 'Echo', false, false);
		expect(shown.error).toBeNull();
		expect(shown.matches).toEqual([{ hash: echo, count: rankOf(echo, refs) }]);

		const hidden = await dataSource.findCommits(graphQuery({ branchRefs: refs, hideBranches: ['refs/heads/hidden'] }), 'Echo', false, false);
		expect(hidden.error).toBeNull();
		expect(hidden.matches).toEqual([]);
	});

	it('Should honour the First Parent option of the graph', async () => {
		const query = graphQuery({ branches: ['main'], onlyFollowFirstParent: true });
		// `Charlie side commit` is only reachable through the second parent of the merge.
		expect((await dataSource.findCommits(query, 'Charlie', false, false)).matches).toEqual([]);
		expect((await dataSource.findCommits(query, 'Golf', false, false)).matches).toEqual([{ hash: golf, count: rankOf(golf, ['--first-parent', 'main']) }]);
	});

	it('Should match the subject and the body of a commit, but not its author, path or tags', async () => {
		expect((await dataSource.findCommits(graphQuery(), 'needle', false, false)).matches).toEqual([{ hash: bravo, count: rankOf(bravo) }]);
		expect((await dataSource.findCommits(graphQuery(), 'Alice Anderson', false, false)).matches).toEqual([]);
		expect((await dataSource.findCommits(graphQuery(), 'a.txt', false, false)).matches).toEqual([]);
		expect((await dataSource.findCommits(graphQuery(), 'v1.0', false, false)).matches).toEqual([]);
	});

	it('Should time out a stalled worker and allow the next search', async () => {
		const graph = graphQuery({ stashes: [{ ...stashes[0], message: 'a'.repeat(100) + '!' }] });
		const result = await dataSource.findCommits(graph, '^(a+)+$', true, true);
		expect(result.error).toContain('Regular expression timed out');
		expect(result.matches).toEqual([]);
		expect((await dataSource.findCommits(graph, '^Bravo', true, true)).matches.map(match => match.hash)).toEqual([bravo]);
	});

	it('Should cancel an expensive regular expression without waiting for the timeout', async () => {
		const graph = graphQuery({ stashes: [{ ...stashes[0], message: 'a'.repeat(100) + '!' }] });
		const controller = new AbortController();
		const pending = dataSource.findCommits(graph, '^(a+)+$', true, true, controller.signal);
		const timer = setTimeout(() => controller.abort(), 250);
		try {
			await expect(pending).rejects.toBe(GIT_QUERY_CANCELLED_MSG);
		} finally {
			clearTimeout(timer);
		}
	});

	it('Should preserve leading and trailing spaces in literals and regular expressions', async () => {
		expect((await dataSource.findCommits(graphQuery(), ' Bravo', false, false)).matches).toEqual([]);
		expect((await dataSource.findCommits(graphQuery(), '^Bravo second commit ', false, true)).matches).toEqual([]);
		expect((await dataSource.findCommits(graphQuery(), ' second ', true, false)).matches).toEqual([{ hash: bravo, count: rankOf(bravo) }]);
	});

	it('Should order matching stashes by date before the shared base and respect the path filter', async () => {
		const query = graphQuery({ stashes: [{ ...stashes[1], date: 1 }, { ...stashes[0], date: 2 }] });
		const result = await dataSource.findCommits(query, 'stashed work|^Filler entry 39$', false, true);
		expect(result.matches.map(match => match.hash)).toEqual([secondStash, firstStash, stashBase]);
		expect((await dataSource.findCommits({ ...query, pathFilter: 'a.txt' }, 'stashed work', false, false)).matches).toEqual([]);
	});

	it('Should match case-sensitively only when it is requested', async () => {
		expect((await dataSource.findCommits(graphQuery(), 'BRAVO', false, false)).matches).toEqual([{ hash: bravo, count: rankOf(bravo) }]);
		expect((await dataSource.findCommits(graphQuery(), 'BRAVO', true, false)).matches).toEqual([]);

		// The messages and the selectors of the stashes are matched with the same rules.
		expect((await dataSource.findCommits(graphQuery(), 'SECOND STASHED', false, false)).matches.map((match) => match.hash)).toEqual([secondStash]);
		expect((await dataSource.findCommits(graphQuery(), 'SECOND STASHED', true, false)).matches).toEqual([]);
	});

	it('Should match a regular expression against the subject and the body separately', async () => {
		// `^` anchors to the start of the subject, as well as to the start of the body.
		const selector = await dataSource.findCommits(graphQuery(), '^stash@\\{1\\}$', true, true);
		expect(selector.matches).toEqual([{ hash: firstStash, count: rankOf(stashBase), ranges: { selector: [[0, 9]] } }]);
		expect((await dataSource.findCommits(graphQuery(), '^Bravo', false, true)).matches).toEqual([{ hash: bravo, count: rankOf(bravo), ranges: { message: [[0, 5]] } }]);
		expect((await dataSource.findCommits(graphQuery(), '^second', false, true)).matches).toEqual([]);
		expect((await dataSource.findCommits(graphQuery(), '^Body line about', false, true)).matches).toEqual([{ hash: bravo, count: rankOf(bravo), ranges: {} }]);

		// `$` anchors to the end of the subject.
		const anchored = await dataSource.findCommits(graphQuery(), '^Filler entry 7$', false, true);
		expect(anchored.matches).toHaveLength(1);
		expect(git(repo, ['log', '-1', '--format=%s', anchored.matches[0].hash])).toBe('Filler entry 7');

		// The `i` flag is used when the keyword is matched case-insensitively, and the `u` flag always is.
		expect((await dataSource.findCommits(graphQuery(), '^bravo', false, true)).matches.map((match) => match.hash)).toEqual([bravo]);
		expect((await dataSource.findCommits(graphQuery(), '^bravo', true, true)).matches).toEqual([]);
		expect((await dataSource.findCommits(graphQuery(), '\\p{Lu}+\\s+root', false, true)).matches.map((match) => match.hash)).toEqual([alpha]);
	});

	it('Should match the hash of a commit with a literal prefix, and with a regular expression anywhere', async () => {
		const prefix = delta.substring(0, 7);
		expect((await dataSource.findCommits(graphQuery(), prefix, false, false)).matches).toEqual([{ hash: delta, count: rankOf(delta) }]);
		// A literal keyword is only matched against the hash when it is hexadecimal and at least 4 characters long.
		expect((await dataSource.findCommits(graphQuery(), delta.substring(0, 3), false, false)).matches.map((match) => match.hash)).not.toContain(delta);
		// Hashes are hexadecimal, so the case of the keyword doesn't matter.
		expect((await dataSource.findCommits(graphQuery(), prefix.toUpperCase(), true, false)).matches).toEqual([{ hash: delta, count: rankOf(delta) }]);
		// A regular expression can match any part of the hash.
		expect((await dataSource.findCommits(graphQuery(), delta.slice(-8), false, true)).matches).toEqual([{ hash: delta, count: rankOf(delta), ranges: { hash: [[delta.length - 8, delta.length]] } }]);
	});

	it('Should match stashes by selector, message and hash at the rank of their base commit', async () => {
		// The stashes are the stashes of the repository, as the graph displays them.
		expect(stashes.map((stash) => stash.selector)).toEqual(['refs/stash@{0}', 'refs/stash@{1}']);
		const stashBaseRank = rankOf(stashBase);
		expect(stashBaseRank).toBe(4);

		expect((await dataSource.findCommits(graphQuery(), 'stash@{1}', false, false)).matches).toEqual([{ hash: firstStash, count: stashBaseRank }]);
		expect((await dataSource.findCommits(graphQuery(), 'SECOND stashed', false, false)).matches).toEqual([{ hash: secondStash, count: stashBaseRank }]);
		expect((await dataSource.findCommits(graphQuery(), secondStash.substring(0, 7), false, false)).matches).toEqual([{ hash: secondStash, count: stashBaseRank }]);
	});

	it('Should apply the path filter, excluding the commits that are only displayed to connect the graph', async () => {
		const pathRevisions = ['--branches', '--full-history', '--simplify-merges', '--', 'a.txt'];
		const filtered = await dataSource.findCommits(graphQuery({ pathFilter: 'a.txt' }), 'commit', false, false);
		expect(filtered.error).toBeNull();
		expect(filtered.matches.map((match) => match.hash)).toEqual([foxtrot, bravo, alpha]);
		expect(filtered.matches.map((match) => match.count)).toEqual([foxtrot, bravo, alpha].map((hash) => rankOf(hash, pathRevisions)));

		// The commits that don't match the path are never reported, even though they are part of the searched
		// history (the graph displays some of them to connect the filtered commits).
		expect((await dataSource.findCommits(graphQuery({ pathFilter: 'a.txt' }), 'Filler', false, false)).matches).toEqual([]);
		// HEAD is displayed as a context commit when it doesn't match the path, so its message must not match.
		expect((await dataSource.findCommits(graphQuery({ pathFilter: 'a.txt' }), 'Post stash', false, false)).matches).toEqual([]);

		// HEAD is matched when it does match the path, at its rank in the filtered history.
		const otherRevisions = ['--branches', '--full-history', '--simplify-merges', '--', 'other.txt'];
		const expected = [postStash[2], postStash[1], postStash[0]].map((hash) => ({ hash: hash, count: rankOf(hash, otherRevisions) }));
		expect((await dataSource.findCommits(graphQuery({ pathFilter: 'other.txt' }), 'Post stash', false, false)).matches).toEqual(expected);

		// The same arguments as the graph are used for the path filter.
		const spawn = jest.spyOn(cp, 'spawn');
		try {
			await dataSource.findCommits(graphQuery({ pathFilter: 'a.txt' }), 'commit', false, false);
			const calls = spawn.mock.calls.map((call) => call[1] as string[]);
			expect(calls).toHaveLength(2);
			const joined = calls.map((args) => args.join(' '));
			expect(joined.filter((args) => args.includes('--full-history --simplify-merges -- a.txt'))).toHaveLength(1);
			expect(joined.every((args) => args.endsWith('-- a.txt'))).toBe(true);
		} finally {
			spawn.mockRestore();
		}
	});

	it('Should only query the hash, subject and body of the commits (no annotations or uncommitted changes)', async () => {
		const spawn = jest.spyOn(cp, 'spawn');
		try {
			const result = await dataSource.findCommits(graphQuery(), 'commit', false, false);
			expect(result.error).toBeNull();
			const calls = spawn.mock.calls.map((call) => call[1] as string[]);
			expect(calls).toHaveLength(1);
			expect(calls.every((args) => args.includes('log'))).toBe(true);
			expect(calls.every((args) => !args.includes('status') && !args.includes('rev-parse') && !args.includes('for-each-ref'))).toBe(true);
			expect(calls.every((args) => !args.some((arg) => arg.includes('--decorate')))).toBe(true);
			// The subject and the body are transferred, rather than the annotated graph or the full commit objects.
			expect(calls.every((args) => args.includes('--format=%H%x00%s%x00%b%x00'))).toBe(true);
		} finally {
			spawn.mockRestore();
		}
	});

	it('Should report an invalid regular expression without any matches', async () => {
		const result = await dataSource.findCommits(graphQuery(), '([a-z', false, true);
		expect(result.matches).toEqual([]);
		expect(result.error).toContain('Invalid regular expression');
	});

	it('Should not query Git when no keyword is provided', async () => {
		const spawn = jest.spyOn(cp, 'spawn');
		try {
			expect(await dataSource.findCommits(graphQuery(), '   ', false, false)).toEqual({ matches: [], error: null });
			expect(spawn).not.toHaveBeenCalled();
		} finally {
			spawn.mockRestore();
		}
	});

	it('Should terminate the Git subprocess of a cancelled query', async () => {
		const spawn = jest.spyOn(cp, 'spawn');
		try {
			const abortController = new AbortController();
			const promise = dataSource.findCommits(graphQuery({ pathFilter: 'a.txt' }), 'commit', false, false, abortController.signal);
			abortController.abort();
			await expect(promise).rejects.toBe(GIT_QUERY_CANCELLED_MSG);
			const children = spawn.mock.results.map((result) => result.value as cp.ChildProcess);
			expect(children.length).toBeGreaterThan(0);
			expect(children.every((child) => child.killed)).toBe(true);
		} finally {
			spawn.mockRestore();
		}
	});
});
