# Frontend Development Guidelines

> Project-specific conventions for the Git Graph Webview frontend.

---

## Overview

The frontend is a strict TypeScript Webview application for a Visual Studio Code extension. It uses browser DOM APIs and responsibility-based classes, with no React/Vue component framework or frontend state library. The extension owns Git and VS Code operations; the Webview requests them over typed messages.

## Guidelines Index

| Guide | Description | Status |
|-------|-------------|--------|
| [Directory Structure](./directory-structure.md) | Module organization and file layout | Complete |
| [Component Guidelines](./component-guidelines.md) | UI class patterns, dependencies and rendering | Complete |
| [Hook Guidelines](./hook-guidelines.md) | Browser event and stateful logic patterns | Complete |
| [State Management](./state-management.md) | View/widget state, persistence and extension data | Complete |
| [Quality Guidelines](./quality-guidelines.md) | Linting, compilation, testing and UI quality | Complete |
| [Type Safety](./type-safety.md) | TypeScript contracts and type organization | Complete |

---

## Pre-Development Checklist

- [ ] Identify whether the change belongs in the extension (`src/`), Webview behavior (`web/`), or both.
- [ ] For Webview changes, read the applicable guides above and inspect the owning widget/module before introducing a new pattern.
- [ ] For changes to Webview/extension messages, update the shared contracts in `src/types.ts` and trace both sender and receiver.
- [ ] Check whether `out/types` needs regeneration with `npm run compile-src` before compiling the Webview.

## Quality Check

- [ ] Run `npm run lint` and the relevant compile command(s).
- [ ] Run relevant Jest tests for behavioral changes; verify uncovered UI interactions in the Extension Development Host.
- [ ] Preserve keyboard/focus behavior, VS Code theme compatibility and safe HTML escaping.

---

**Language**: These guidelines are written in English, matching the project spec convention.
