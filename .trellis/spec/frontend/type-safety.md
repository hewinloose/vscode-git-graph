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
