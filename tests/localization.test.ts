import { readFileSync } from 'fs';
import { join } from 'path';
import { Script, createContext, runInContext } from 'vm';
import { ScriptTarget, transpileModule } from 'typescript';

const read = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

describe('Native localization', () => {
	it('provides both translations for every manifest key, with the same placeholders', () => {
		const keys = new Set(Array.from(read('package.json').matchAll(/"%([\w.-]+)%"/g), match => match[1]));
		const english: Record<string, string> = JSON.parse(read('package.nls.json'));
		const chinese: Record<string, string> = JSON.parse(read('package.nls.zh-cn.json'));
		expect(new Set(Object.keys(english))).toEqual(keys);
		expect(new Set(Object.keys(chinese))).toEqual(keys);
		for (const key of keys) {
			expect(chinese[key].trim()).not.toBe('');
			expect(chinese[key].match(/\$\d+|#git-graph\.[\w.]+#/g)).toEqual(english[key].match(/\$\d+|#git-graph\.[\w.]+#/g));
		}
		const rebase = 'config.dialog.rebase.launchInteractiveRebase.description';
		expect(english[rebase]).toContain('Todo Editor');
		expect(chinese[rebase]).toContain('任务编辑器');
	});
});

// Run the Webview scripts in their shared scope without starting the graph or a Git process.
const scripts = ['localization', 'dialog', 'main'].map(name => new Script(transpileModule(read(`web/${name}.ts`), {
	compilerOptions: { target: ScriptTarget.ES2020 }
}).outputText, { filename: `web/${name}.js` }));

function webview(lang: string) {
	const sendMessage = jest.fn();
	const buttons: Record<string, () => void> = {};
	const rendered: string[] = [];
	const context = createContext({
		window: { addEventListener: jest.fn() },
		document: {
			documentElement: { lang },
			body: { appendChild: jest.fn(), clientHeight: 800 },
			createElement: () => ({
				style: {}, clientHeight: 100, remove: jest.fn(),
				appendChild: (content: { innerHTML: string }) => rendered.push(content.innerHTML)
			}),
			getElementsByClassName: () => [],
			getElementById: (id: string) => ({ addEventListener: (_event: string, callback: () => void) => { buttons[id] = callback; } })
		},
		ContextMenu: jest.fn(() => ({ isOpen: () => false })),
		EventOverlay: jest.fn(() => ({ create: jest.fn(), remove: jest.fn() })),
		TargetType: { Repo: 'repo' }, ELLIPSIS: '...', SVG_ICONS: { loading: '' }, UNCOMMITTED: '*',
		alterClassOfCollection: jest.fn(), escapeHtml: (value: string) => value, sendMessage, queueMicrotask
	});
	for (const script of scripts) script.runInContext(context);
	return { run: (code: string): unknown => runInContext(code, context), rendered, buttons, sendMessage };
}

describe('Webview localization', () => {
	it.each([
		['zh-CN', '删除储藏...', '确认删除'],
		['en', 'Drop Stash...', 'Yes, drop']
	])('renders the %s stash menu and confirmation without translating Git arguments', async (language, title, confirm) => {
		const view = webview(language);
		const action = view.run(`GitGraphView.prototype.getStashContextMenuActions.call({
			currentRepo: '/repo/Branches', config: { contextMenuActionsVisibility: { stash: { drop: true } } }
		}, { ref: 'stash@{0}', type: 'repo' }).flat().find(item => item.visible)`);
		expect(action).toMatchObject({ title });
		view.run(`GitGraphView.prototype.getStashContextMenuActions.call({
			currentRepo: '/repo/Branches', config: { contextMenuActionsVisibility: { stash: { drop: true } } }
		}, { ref: 'stash@{0}', type: 'repo' }).flat().find(item => item.visible).onClick()`);
		expect(view.rendered[0]).toContain(confirm);
		expect(view.sendMessage).toHaveBeenCalledWith({ command: 'dialogState', open: true });
		view.buttons.dialogAction();
		await Promise.resolve();
		expect(view.sendMessage).toHaveBeenCalledWith({ command: 'dropStash', repo: '/repo/Branches', selector: 'stash@{0}' });
		expect(view.sendMessage).not.toHaveBeenCalledWith({ command: 'dialogState', open: false });
		view.buttons.dialogSecondaryAction();
		await Promise.resolve();
		expect(view.sendMessage).toHaveBeenLastCalledWith({ command: 'dialogState', open: false });
	});

	it('formats plural warnings, preserves literal placeholders and does not translate real commit messages', () => {
		const zh = webview('zh-CN');
		const warning = 'localizePlural(2, \'Warning: Commit is not on Remote\', \'Warning: Commit is not on Remotes\')';
		expect(zh.run(warning)).toBe('警告：远程存储库中没有此提交');
		expect(webview('en').run(warning)).toBe('Warning: Commit is not on Remotes');
		expect(zh.run('localize(\'Commit message, hash or stash@{0}\')')).toContain('stash@{0}');
		expect(zh.run('localize(\'This branch is on the remotes: {0}\', \'origin$&{0}\')')).toBe('此分支位于以下远程存储库：origin$&{0}');
		expect(zh.run('displayCommitMessage({ hash: \'abc123\', message: \'Uncommitted Changes\' })')).toBe('Uncommitted Changes');
		expect(zh.run('formatRelativeTime(2, \'day\')')).toBe('2天前');
	});
});
