# Frontend CSS Guidelines

## Scope

This document defines where CSS should live in `apps/app` and when a style rule is allowed to enter a global stylesheet.

The goal is to keep CSS ownership obvious, reduce growth of `client/main.css` and its global imports, and make route/component code-splitting effective.

## Default rule

New styles should be owned by the route or component that renders the UI.

- route or page styles:
  import them from the route entry or page component
- component-specific styles:
  keep them in a colocated CSS file imported by that component
- global CSS:
  use only for tokens, base/reset, shared primitives/utilities, and true cross-route workbook/grid core

If you are unsure, assume the style should not go into a global stylesheet.

## Current ownership model

Token and theme source of truth:

- `client/tokens.css`
- `client/tokens.base.css`
- `client/themes/*.css`

Global core styles:

- `client/main.css`
- `client/styles/base.css`
- `client/styles/primitives.css`
- `client/styles/shell.css`
- `client/styles/toolbar.css`
- `client/styles/workbook.css`
- `client/styles/fullscreen.css`

Route-level styles:

- `client/styles/pages/home.css`
- `client/styles/pages/sheet-page.css`
- `client/styles/pages/toolbar-integrations.css`
- `client/styles/pages/approvals.css`

Component-owned colocated styles already exist in workbook UI and should be treated as the preferred pattern for new feature work.

## Placement rules

Put the style next to the owner when one route or one component clearly owns it.

Examples:

- `HomePage.jsx` or app-shell fallback UI:
  route-level CSS
- `SheetPage.jsx` and sheet-only layout:
  route-level CSS
- `WorkbookShellBits.jsx` export menu:
  colocated component CSS
- `WorkbookFormulaTrackerPanel.jsx`:
  colocated component CSS
- `ToolbarDropdownMenu.jsx` shared dropdown skin:
  colocated component CSS used by workbook components

Keep a rule in a global stylesheet only if at least one of these is true:

- it is a token or theme variable
- it is reset/base behavior
- it is a shared primitive such as button, panel, field, pill, badge, or dropdown trigger
- it is workbook/grid core that is used broadly and cannot reasonably be owned by one route or component

## What should not go into global CSS

Do not add new feature-specific rules to:

- `client/main.css`
- `client/styles/shell.css`
- `client/styles/toolbar.css`
- `client/styles/workbook.css`
- `client/styles/fullscreen.css`

unless the rule is genuinely shared across unrelated owners.

Examples of bad candidates for global CSS:

- dialog or panel styling used by one workbook component
- one page's layout tweaks
- one toolbar menu's option states
- one overlay's preview or attachment styling

## Exceptions

A new global rule is acceptable if all of the following are true:

1. at least two unrelated owners need the exact same styling contract
2. colocating the rule would duplicate the same CSS or create drift
3. the rule is stable enough to be a primitive or workbook-core concern

When making an exception, prefer:

1. extend `primitives.css` if it is a reusable UI primitive
2. keep route-level responsive overrides with the route
3. document the reason in the PR or task notes if the placement is not obvious

## Review checklist

Before adding CSS, ask:

1. Which file renders this UI?
2. Is the owner one route, one component, or true shared core?
3. Can this be expressed with existing tokens and primitives?
4. Am I about to add feature CSS to a global file out of habit rather than need?

If the honest answer to `4` is yes, move the style next to the owner instead.
