# Quality Guidelines

> Build, lint, test and interaction-quality checks for frontend changes.

---

## Overview

The repository uses TypeScript, ESLint and Jest. Frontend code is in `web/`; Jest tests are currently under `tests/` and primarily exercise extension-side behavior. Follow `CONTRIBUTING.md` for the development workflow and use focused checks while iterating.

## Required Checks

- Run `npm run lint` for TypeScript linting across `src/`, `tests/` and `web/`.
- Run `npm run compile-src` before `npm run compile-web` if generated backend types in `out/types` are missing or changed.
- Run `npm run compile-web` for frontend TypeScript and packaging validation.
- Run `npm test -- --runInBand` for the Jest suite when behavior or shared contracts change; use a focused Jest path for a narrow extension-side change.
- For a complete extension verification, `npm run compile` runs lint, clean, backend compile and frontend compile.

## Interaction and Accessibility

Preserve keyboard interaction, focus behavior, accessible names/tooltips, and native input semantics when changing widgets. Keep styles compatible with VS Code themes by using the existing `--vscode-*` CSS variables. Verify loading, empty, disabled and error states when the affected UI has them.

## Security and Rendering

Escape dynamic text with `escapeHtml` before concatenating it into HTML strings. Do not pass repository data or user-configured values directly into `innerHTML`. Continue to use typed message contracts for Webview/extension communication.

## Testing Expectations

Add or update tests for behavior that can be covered by the existing Jest setup. Tests live in `tests/*.test.ts`, use Jest `describe`/`it`/`expect`, and mock VS Code and process APIs through `tests/mocks/`. The current suite is primarily backend-focused; do not claim frontend DOM behavior is covered unless a suitable test is added. For visual or interaction changes that are not covered by Jest, verify the affected behavior in the VS Code Extension Development Host as described in `CONTRIBUTING.md`.

## Common Mistakes

- Running frontend compilation before generating the shared backend types.
- Treating a clean lint run as a substitute for TypeScript compilation or behavioral tests.
- Adding frontend tests that depend on a browser DOM without configuring an appropriate test environment.
- Ignoring theme variables, keyboard interactions, or escaping when rendering dynamic content.

## Examples

- `package.json`: `lint`, `compile-src`, `compile-web`, `compile` and `test` scripts.
- `jest.config.js`: Jest discovers `tests/**/*.test.ts` and transforms TypeScript with `ts-jest`.
- `tests/utils.test.ts`: test setup, mocks and behavior-focused assertions.
- `CONTRIBUTING.md`: Extension Development Host and full packaging verification steps.
