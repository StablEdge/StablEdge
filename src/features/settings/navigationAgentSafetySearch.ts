/**
 * 设置 › 模型与 Agent › 安全 这一页能搜到的词条，由 `navigation.ts` 的 `SETTINGS_GROUPS` 引用。
 *
 * 写法见 `navigation.ts` 顶部 `search` 的说明：只登记小节 / 行标题，都在 settings 命名空间。
 * 顺序就是页面上从上到下的顺序。这里只管登记，不 import `navigation.ts`。
 *
 * 「白名单中的同事」那一行只有企业账号有；个人账号搜到它会跳到这一页，但没有可高亮的行。
 */
export const AGENT_SAFETY_SEARCH = [
  "agent.safety.title",
  // 12-01：等待秒数并进了「确认卡等待时长」这一行，不再单独登记。
  "agent.cardTimeout.title",
  "agent.scope.title",
  "agent.terminalLogs.title",
  "agent.dispatchRules.title",
  "agent.dispatchRules.allowlist.title",
] as const;
