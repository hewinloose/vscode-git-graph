# Hook Guidelines

> Stateful browser logic conventions in the Git Graph Webview.

---

## Overview

This project does not use React or framework hooks. Stateful UI behavior is implemented in TypeScript classes and browser event listeners. Do not add `use*` hooks or a hook library unless the frontend architecture is deliberately changed.

## Stateful Logic Patterns

Keep state that belongs to a widget in that widget's class. `FindWidget`, `SettingsWidget` and `Dropdown` hold their own visibility, selection, scroll or input state. The main view owns repository and commit state and delegates specialized UI behavior to widget instances.

Use named observer methods for groups of related browser events when that makes the lifecycle clear. `GitGraphView` calls methods such as `observeWindowSizeChanges`, `observeViewScroll` and `observeKeyboardEvents` during construction. Small one-off interactions are bound directly with `addEventListener`.

## Data and Event Flow

Webview-to-extension requests go through `sendMessage` in `web/utils.ts`, which posts a typed `GG.RequestMessage` using `acquireVsCodeApi()`. Extension responses are handled by the message listener in `web/main.ts`. Keep message payloads aligned with the shared types in `src/types.ts` (exposed to frontend compilation through `web/global.d.ts`).

## Naming Conventions

Browser observer methods use descriptive names beginning with `observe` (for example, `observeTableEvents`). Framework hook naming conventions such as `useSomething` do not apply.

## Common Mistakes

- Introducing React hook assumptions into this non-React Webview.
- Registering a second message path instead of using the existing typed message helper.
- Duplicating an observer or DOM helper that already exists in `web/utils.ts` or the owning widget.
- Letting widget state drift from its owning view; use the widget's public methods and state snapshot patterns where present.

## Examples

- `web/main.ts`: `observeWindowSizeChanges`, `observeWebviewStyleChanges`, `observeViewScroll` and `observeKeyboardEvents`.
- `web/findWidget.ts`: widget-owned state and DOM event handling.
- `web/utils.ts`: `sendMessage` and persistent VS Code API access.
