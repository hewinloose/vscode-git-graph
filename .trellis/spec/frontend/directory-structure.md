# Directory Structure

> Actual layout of the Git Graph Webview frontend.

---

## Overview

The frontend is a single TypeScript Webview application in `web/`. It is not organized as a React/Vue component tree or by feature folders. The Webview code is split into top-level files by UI responsibility, with matching stylesheets under `web/styles/`.

## Directory Layout

```text
web/
├── main.ts                 # GitGraphView orchestration and Webview entry point
├── graph.ts                # SVG commit graph
├── dropdown.ts             # Shared control-bar dropdown
├── dialog.ts               # Dialog UI
├── contextMenu.ts          # Context menus
├── findWidget.ts           # Find widget
├── settingsWidget.ts       # Repository settings widget
├── textFormatter.ts        # Commit/tag text parsing and formatting
├── utils.ts                # Shared DOM, formatting, state and message helpers
├── global.d.ts             # Webview and shared frontend type declarations
├── tsconfig.json           # Frontend TypeScript configuration
└── styles/
    ├── main.css
    ├── contextMenu.css
    ├── dialog.css
    ├── dropdown.css
    ├── findWidget.css
    └── settingsWidget.css
```

The Webview HTML is assembled by the extension-side view providers under `src/`; frontend scripts and styles are packaged into the Webview rather than maintained as standalone HTML pages.

## Module Organization

Keep UI behavior in its existing responsibility-based file. `main.ts` coordinates repository data, rendering, Webview messages and the widgets; reusable UI surfaces live in their own classes (`Dropdown`, `Dialog`, `ContextMenu`, `FindWidget`, `SettingsWidget`); shared DOM and formatting helpers live in `utils.ts`; graph drawing and text formatting have dedicated modules.

Place styles in the stylesheet matching the UI surface. Keep cross-surface or page-level rules in `web/styles/main.css`. There are no nested feature directories in the current frontend; do not introduce a new folder convention without a concrete grouping need.

## Naming Conventions

- TypeScript source files use lower camel case (`settingsWidget.ts`, `textFormatter.ts`).
- UI classes and interfaces use PascalCase (`SettingsWidget`, `DropdownOption`).
- CSS classes use lower camel case (`dropdownOpen`, `settingsSection`); stable top-level elements commonly use IDs.
- Match a widget's stylesheet name to its TypeScript file where a dedicated stylesheet exists.

## Examples

- `web/main.ts` composes `Graph`, `Dropdown`, `FindWidget` and `SettingsWidget` and owns the main view lifecycle.
- `web/dialog.ts` and `web/contextMenu.ts` each encapsulate a distinct interactive surface.
- `web/styles/settingsWidget.css` and `web/styles/findWidget.css` keep widget-specific styles separate from `web/styles/main.css`.
- `src/gitGraphView.ts` and `src/gitGraphPanelView.ts` provide the extension-side Webview integration.
