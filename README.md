# dsh-message-translate

[简体中文](README.zh.md)

Adds a Translate button to finalized text messages;
clicking streams a Markdown-preserving translation below the message using the LLM already configured in DSH.

- Hover an earlier message (or check the action row under the latest reply) and click the translate icon.
  The inline card streams the translation with DSH's native Markdown renderer, preserving headings, lists,
  tables, math formulas, and code blocks.
- In **Auto** mode, messages in another language translate into the active interface language, while messages already
  in the interface language automatically flip (Chinese ↔ English; other interface languages → English).
  Code blocks, inline code, math, and URLs are stripped before language detection.
- Switch target languages temporarily in the card header, copy or retranslate the result,
  or choose a dedicated DSH model and default target language on the plugin details page.
- Nothing is sent before you click, translations stay in memory for the current view only,
  and closing a running card cancels the upstream model request immediately.

Requires DeepSeek Harness `0.2.2-rc.5` or newer and at least one configured LLM provider in DSH.
Enable **Message translation** in **Session Modular Improvement Plan**, or run `pnpm install` in this directory
and select it in **Plugins → Add plugin** (or via `install_bundle`).

[Project documentation](docs/README.md)
