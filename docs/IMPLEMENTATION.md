# 消息翻译实现说明

产品体验与成功标准见[产品设计](../DESIGN.md)。

## 扩展点接入

- **助手消息**：通过 `conversation.chat.assistant-actions` 列表插槽直接在原生操作行内渲染触发按钮。
- **用户消息**：由于尚无逐消息操作插槽，继续通过 `conversation.chat.user.before` 挂载隐藏锚点，
  读取 `data-chat-node-key` 定位当前 Chat 节点与正文，
  将触发按钮 portal 到原生用户操作行 `[data-clock="start"]` 的 Copy 按钮之后。
- **卡片宿主与排版**：两个入口均在操作行之后插入卡片宿主容器（`.dshmt-host`），
  卡片内部复用 `@deepseek-ai/dsh-client-ui-primitives` 的 `MarkdownText`（`variant="compact"`、`streaming` 模式，
  并通过 `useMemo` 固定 `MarkdownLabels` 引用以保持增量解析缓存）、`Menu`、`Button`、`Tooltip`、`StateDot`、
  `TextShimmer` 与 `useClipboardCopy`。
- **归档查看**：翻译只读取消息，不写入会话。
  触发按钮和卡片根节点带 `data-archive-safe`，「查看归档会话」据此在只读归档中放行它们。
  标记的含义以[共享会话列表的接入说明](../../../packages/dsh-session-list/docs/ecosystem.md)为准。
- **详情页设置**：客户端可选注入 `configForms`，
  挂载 `plugins.bundle.config` 面板（基于 `@miorin/dsh-plugin-knobs-ui`），实时读写 `model` 与 `targetLanguage`。
- 上述宿主标记按当前 DSH 核对，升级 DSH 后需复查。

## Host 路由与模型执行

- **配置与 Schema**：`src/host/index.ts` 使用 `@deepseek-ai/schemastery` 声明 volatile
  字段 `model`（默认 `""`）与 `targetLanguage`（默认 `"auto"`），
  并通过 `settings.configure({ auto: false }, ctx.fiber)` 声明由详情页自定义界面承接。
- **模型目录路由**：`GET /api/dsh-message-translate.models` 汇总 `ctx.llm.listProviders()` 与 `listModels()`，
  按 `deepseek-account`、`deepseek-official` 优先排序，容忍个别适配器报错，并返回解析后的 `defaultRoute`。
- **流式翻译路由**：`POST /api/dsh-message-translate.stream` 校验请求体与长度上限（60,000 字符 / 200,000 字节），
  按「请求显式模型 → 插件配置模型 → `agentDefaultModel.currentSelection()` → 首个可用目录模型」顺序解析路由，
  调用 `ctx.llm.prepareCall()` 选中最低 `reasoning.efforts[0]` 档位（缺省 `maxTokens` 时兜底 8192），
  并以 SSE（`meta` / `delta` / `done` / `error`）向客户端流式返回译文。
- **隔离与防护**：源消息文本放入无碰撞动态 XML 标签（如 `<source_text>`）中与系统提示词隔离，
  忽略 `reasoning-delta`，并在客户端断连或读流取消时立即中止上游 `AbortController`。
  Host 对 `@deepseek-ai/dsh-llm` 仅保留 `import type`，避免把上游运行时打进 `index.js`。

## 升级验证点

DSH 升级后重新确认：用户操作行的 `[data-clock="start"]` 与首个按钮为 Copy、助手操作行的 `[data-clock="end"]`、
`data-chat-node-key` 位于 Chat 节点外层、`assistant-actions` / `user.before` / `plugins.bundle.config` 插槽，
以及 `ctx.llm.prepareCall`、`ctx.connection.fetch.register`、`configForms` 与 `MarkdownText` 的导出接口保持兼容。
