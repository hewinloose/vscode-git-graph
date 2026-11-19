# Component Guidelines

> UI construction patterns used by the Git Graph Webview.

---

## Overview

The frontend uses browser DOM APIs and TypeScript classes, not a component framework. Interactive surfaces encapsulate their DOM references, state and event handlers in classes. The main `GitGraphView` coordinates data and composes these surfaces.

## Component Structure

A UI surface typically has a class with private DOM/state fields, a constructor that receives required dependencies or element IDs, and public methods for lifecycle operations. Keep rendering and event handling close to the state they operate on. Use `private` for implementation details and `public` for methods called by other frontend classes.

Example from `web/settingsWidget.ts`:

```ts
class SettingsWidget {
	private readonly view: GitGraphView;
	private readonly widgetElem: HTMLElement;

	constructor(view: GitGraphView) {
		this.view = view;

		this.widgetElem = document.createElement('div');
		this.widgetElem.id = 'settingsWidget';
		this.widgetElem.innerHTML = '<h2>Repository Settings</h2><div id="settingsContent"></div>';
		document.body.appendChild(this.widgetElem);
	}
}
```

## Props and Dependencies

There are no framework props. Pass collaborators as constructor arguments and use typed method parameters for changing inputs. `SettingsWidget` receives its owning `GitGraphView`; `Dropdown` receives options such as its element ID, behavior flags and callbacks. Avoid introducing implicit dependencies on unrelated global state when an existing collaborator provides the needed data.

## DOM and Styling

- Use the established IDs/classes and `alterClass` helper to synchronize state with CSS.
- Follow the existing widget-specific stylesheet split; page-level and shared graph styles belong in `web/styles/main.css`.
- Use VS Code theme CSS variables for colors and editor-derived styling, as in `web/styles/main.css` and `web/styles/settingsWidget.css`.
- The current UI frequently builds HTML strings. Escape dynamic text with `escapeHtml` before inserting it into HTML; raw HTML is appropriate only for trusted markup such as the static SVG icon constants.

## Accessibility and Interaction

Preserve keyboard behavior, focus management, tooltips/titles, and semantic form controls when changing UI. Existing controls use native inputs and explicit keyboard event handlers; see `web/dialog.ts` and `web/findWidget.ts`. Do not replace a working keyboard path with mouse-only handling.

## Common Mistakes

- Assuming React/Vue lifecycle, props, or hooks exist; this frontend has none.
- Inserting unescaped repository, commit, remote, or user-configured text into `innerHTML`.
- Adding widget styles to a different widget's stylesheet or duplicating an existing shared helper.
- Changing an element ID without updating its TypeScript lookup and CSS selectors.

## Examples

- `web/settingsWidget.ts`: widget lifecycle, rendering, dependency on the owning view and event binding.
- `web/dropdown.ts`: reusable control with constructor-provided behavior and callbacks.
- `web/dialog.ts`: dialog and input interactions, including keyboard handling.
- `web/utils.ts`: `escapeHtml`, `alterClass` and other shared DOM helpers.
