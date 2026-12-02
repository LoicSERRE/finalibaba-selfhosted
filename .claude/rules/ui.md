---
paths:
  - "components/**"
  - "app/**/*.tsx"
  - "app/globals.css"
---

# UI components

## Rules

- **Every rendered amount carries the `amount` class** (`dev-docs/platform.md`, "Discretion mode"): it is what discretion mode scrambles (blurred until hydration), and an unmarked figure just stays readable. Percentages are deliberately left readable. `__tests__/discretion.test.ts` fails on a `formatCurrency` outside an `amount` element; chart axes/tooltips are covered by selectors in `globals.css`.
- **Undoable deletions** (`dev-docs/platform.md`, "Toasts and undo"): an action that deletes something a user may regret snapshots it with `lib/services/undo-deletion.ts`, returns `{ undoToken }` from `rememberUndo`, and its `DeleteButton` gets `undoable` (no confirmation dialog, a toast with "Annuler"). Revocations and anything security-sensitive keep the dialog: undoing them would re-grant access. Raise toasts with `toast()` from `components/ui/toast.tsx`.
- **`<main>` sets no overflow** (`components/layout/main-content.tsx`): the window scrolls, so an `overflow-*-auto` there scrolls nothing but makes every `sticky` inside it stop sticking - that broke the offline banner and the Settings tab menu until v2.14. `__tests__/main-content.test.ts` guards it.
- **Dates in client components**: `formatDateShort(date, localeToIntl(useLocale()))`, never a bare `toLocaleDateString()` (hydration mismatch).

## Design tokens

Defined in `globals.css`. Never use raw Tailwind colour classes for brand colours. Values below are the dark palette (the bare `:root` default) - see "Light theme" in `dev-docs/platform.md` for the `[data-theme="light"]` override values and why most, but not all, of these tokens have a light-mode counterpart.

| Token | Value | Use |
|---|---|---|
| `--accent` | #6366f1 | Active nav, primary highlight |
| `--positive` | #22c55e | Positive deltas |
| `--negative` | #ef4444 | Negative deltas, liabilities |
| `--surface` | #13131a | Card backgrounds |
| `--surface-elevated` | #1a1a24 | Hover states |
| `--border` | #2a2a38 | Dividers |
| `--muted` | #a1a1aa | Secondary text |
