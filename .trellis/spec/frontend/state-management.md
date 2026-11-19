# State Management

> State ownership and persistence in the Git Graph Webview.

---

## Overview

There is no Redux, Zustand, MobX, React Context or server-state library in the frontend. State is held by the owning view/widget classes, exchanged with the extension through typed Webview messages, and selectively persisted through the VS Code Webview API or extension state.

## State Categories

- **View state:** `GitGraphView` in `web/main.ts` owns the active repository, loaded branches/commits, filters, selections and refresh state.
- **Widget state:** `FindWidget`, `SettingsWidget`, `Dropdown`, `Dialog` and `ContextMenu` own their local interaction state.
- **Persisted Webview state:** `acquireVsCodeApi().getState()` / `setState()` are wrapped in `web/utils.ts`; `WebViewState` is described in `web/global.d.ts`. The main view saves and restores its state when the Webview is recreated.
- **Extension state/configuration:** data that belongs to VS Code or repository configuration is read and changed through extension messages and extension-side managers. Frontend requests use `sendMessage` in `web/utils.ts`.

## Ownership Rules

Keep transient interaction state local to its view/widget. Keep state needed to reconstruct the Webview in `WebViewState` and use the existing save/restore flow. Use the extension as the authority for Git/repository operations and VS Code configuration; do not duplicate backend-owned data as a competing source of truth. Derived display state should be calculated from its source when practical.

## Server State

There is no frontend query cache. The extension fetches repository/configuration data and posts responses to the Webview. Request/response handling is in `web/main.ts`; typed message contracts are in `src/types.ts`. Preserve refresh IDs and request-state checks when changing asynchronous loading flows.

## Common Mistakes

- Adding a second global state store for values already owned by `GitGraphView` or the extension.
- Persisting ephemeral UI state without considering the existing `getState`/`setState` restore contract.
- Updating a frontend copy of repository/configuration data without keeping the extension-side state synchronized.
- Treating Webview message data as untyped; use the `GG.RequestMessage` and response types.

## Examples

- `web/main.ts`: repository/commit state and coordinated load/refresh operations.
- `web/global.d.ts`: `WebViewState` snapshot type.
- `web/utils.ts`: wrappers around `acquireVsCodeApi`, `getState`, `setState` and `postMessage`.
- `src/extensionState.ts`: extension-side persisted state authority.
