# Changelog

## 0.1.8 — 2026-12-30

- Support DSH 0.4.1 and align the installation range and build dependencies with this release line.

## 0.1.7 — 2026-12-29

- Expose switch control in atlas settings.
- Adopt shared portal and style primitives.

## 0.1.6 — 2026-12-28

- Limit translations of user messages to 82% of the available width so they fit narrow chats.

## 0.1.5 — 2026-12-26

- Support the DSH 0.4.0 release line.

## 0.1.4 — 2026-12-22

- Translate messages in read-only archives opened by **View archived chats**.
- Declare a read-only Atlas detail entry, unify third-party notices, shorten the detail page, and align localized copy.

## 0.1.3 — 2026-12-15

- Bind the detail settings form callbacks and support DSH 0.3.0.

## 0.1.1

- Replace the browser-direct Google Translate endpoint
  with authenticated Host routes (`/api/dsh-message-translate.models` and `/api/dsh-message-translate.stream`) powered
  by DSH's configured LLM (`ctx.llm`).
- Stream translations over SSE and render results with DSH's native `MarkdownText` so headings, lists,
  tables, math formulas, and code blocks remain formatted.
- Automatically select the route's minimal reasoning effort during `ctx.llm.prepareCall`
  and support smart bidirectional auto-flipping (`zh ↔ en`, other UI locales → `en`)
  after stripping code blocks and URLs.
- Add per-card target language switching (with per-message in-memory cache), copy translation, retranslate,
  and partial-output preservation on errors.
- Add a detail-page settings panel (`plugins.bundle.config`) using `@miorin/dsh-plugin-knobs-ui`
  and volatile plugin `Config` for selecting a translation model and default target language.

## 0.1.0

- Add a Translate action to the native action row of every user and assistant message.
- Translate message text into the active interface language through Google Translate.
- Show the translation in a card under the message, with loading, error, retry, and hide states.
- Label the action with Google and name the network or HTTP failure instead of a generic error.
- Announce loading and completion to assistive technology, return focus on close and retry,
  and add an open-state highlight.
- Size a short user-message card to its content instead of the bubble's maximum width.
- Show "Already in …" when the detected language matches the interface language.
- Redesign the in-app translate glyph to match DSH's 1px icon weight and replace the bundle branding icon
  with overlapping source/target speech bubbles harmonized with Session Atlas.
