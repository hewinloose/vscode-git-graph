# Type Safety

> TypeScript contracts and type organization used by the frontend.

---

## Overview

The Webview compiles as strict TypeScript (`web/tsconfig.json` enables `strict`, `noImplicitAny`, `noUnusedLocals` and `noUnusedParameters`). The frontend is compiled as browser code with `module: "none"`; its scripts share the Webview global scope. Backend/shared contracts are imported into `web/global.d.ts` from the generated `out/types` declarations, so `npm run compile-src` must be run before the first frontend compile when those declarations are absent or stale.

## Type Organization

- Put cross-layer request/response and domain contracts in `src/types.ts`; the frontend consumes them through the `GG` namespace.
- Put Webview-only global state and DOM model declarations in `web/global.d.ts`.
- Keep a type local to the module when it is only used there, such as `DropdownOption` in `web/dropdown.ts` or widget state interfaces in their owning widget.
- Prefer `readonly` for data that is not mutated, as used in `DropdownOption` and `SettingsWidgetState`.

## Validation and Narrowing

This codebase does not use a runtime schema-validation library in the Webview. Narrow nullable values explicitly and use type guards/discriminated unions where needed. At extension message boundaries, preserve the shared message types and existing validation/dispatch behavior rather than casting payloads to unrelated shapes.

## Common Patterns

The code uses domain enums and discriminated unions from `src/types.ts`, generic helpers in `web/utils.ts`, and unions for DOM tree nodes in `web/global.d.ts`. Keep request/response additions consistent across the shared type definition and both message-handling sides.

### Single-commit file diffs

1. **Scope** — Opening a modified file from a single commit's details.
2. **Signatures** — `RequestViewDiff.firstParentHash?: string` and the optional final `firstParentHash` argument to `viewDiff`.
3. **Contract** — Keep `fromHash` and `toHash` equal to the selected commit and supply the full `commitDetails.parents[0]` as `firstParentHash`. Use seven characters for the title only. If Gitective is available and the built-in Git API resolves both file URIs to the same requested repository, use `toGitUri` with the full parent and current IDs. Gitective's blame parser does not accept `git-graph:` or a `^` revision expression in `git:` URIs.
4. **Fallbacks** — If the integration is unavailable or the built-in diff command rejects, preserve the `git-graph:` provider and `${toHash}^` left revision. An absent parent uses the existing title. Uncommitted, added, deleted and explicit comparison requests use their existing rules. Do not delegate to Gitective's own diff or enable its revision navigation.
5. **Cases** — For `package.json` in `23997f1` with first parent `f340847`, use `package.json (f340847) ↔ package.json (23997f1)`. For an explicit comparison, omit `firstParentHash` and pass the two selected revisions.
6. **Regression tests** — Assert the title and fallback revisions in `tests/gitGraphView.test.ts`, and the absolute paths, full hashes and fallback behavior of the `vscode.diff` command in `tests/utils.test.ts`.
7. **Parent source** — The commit details contain the first parent used for the diff. The displayed graph can contain rewritten parent links.

## Forbidden Patterns

- Do not add implicit `any`; strict compiler options are enabled.
- Avoid `any` and unchecked type assertions when a typed DOM lookup, narrowing, or shared contract is available. Existing non-null assertions and casts exist around known template elements; do not expand them without a clear invariant.
- Do not duplicate shared domain types in `web/` when they belong to `src/types.ts`.
- Do not use ES module imports/exports in regular Webview scripts; `web/tsconfig.json` uses `module: "none"`. `web/textFormatter.ts` is an isolated module because it exports a reusable parser namespace.

## Examples

- `web/global.d.ts`: `WebViewState`, `ExpandedCommit` and file-tree discriminated unions.
- `web/dropdown.ts`: local readonly `DropdownOption` and typed callbacks.
- `web/textFormatter.ts`: exported parser types and discriminated node unions.
- `src/types.ts`: shared extension/Webview message and domain contracts.
