/**
 * 设置 › 通用 › 对话 这一页能搜到的词条，由 `navigation.ts` 的 `SETTINGS_GROUPS` 引用。
 *
 * 写法见 `navigation.ts` 顶部 `search` 的说明：只登记小节 / 行标题，都在 settings 命名空间。
 * 顺序就是页面上从上到下的顺序。这里只管登记，不 import `navigation.ts`。
 */
export const GENERAL_CHAT_SEARCH = [
  "general.chat.artifacts.title",
  "general.chat.artifacts.sidebar.title",
  "general.chat.artifacts.peek.title",
  "general.chat.artifacts.badge.title",
  "general.chat.artifacts.turnEnd.title",
  "general.chat.examples.title",
  "general.chat.examples.show.title",
  "general.chat.examples.more.title",
  "general.chat.examples.todo.title",
  "general.chat.examples.plugins.title",
  "general.chat.examples.hidden.title",
  "general.chat.layout.title",
  "general.chatColumnWidth.title",
  "general.chatColumnCustomWidth.title",
  "general.chatFontFamily.title",
  "general.chat.expandProcess.title",
  "general.chat.send.title",
  "general.chat.pinSentAfterDone.title",
  "voice.title",
  "voice.dictation.title",
  "voice.pause.title",
] as const;
