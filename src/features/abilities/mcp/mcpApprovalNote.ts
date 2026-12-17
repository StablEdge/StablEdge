/**
 * 工具页审批状态后的补充说明（设计稿 ⑤）：说清「始终允许」来自工具级规则还是服务器级规则
 * （服务器级覆盖全部工具，宿主 `rules_eval` 硬规则 1）。规则列表只有展示用规范名：工具级规则的
 * pattern 就是工具规范名，服务器级规则是 `mcp__<server>__*`。
 */
import type { McpRuleView, McpToolView } from "../../../generated/commands";
import { RULE_KIND_ALLOW } from "./constantsAllow";

/** 服务器级规则 pattern 的结尾通配符，与宿主 `constants_text::RULE_WILDCARD` 一致。 */
const SERVER_RULE_WILDCARD = "*";
const TOOL_APPROVAL_ALWAYS = "always";

export const APPROVAL_NOTE = {
  TOOL_RULE: "toolRule",
  SERVER_RULE: "serverRule",
} as const;
export type ApprovalNote = (typeof APPROVAL_NOTE)[keyof typeof APPROVAL_NOTE];

function activeAllows(rules: readonly McpRuleView[], serverId: string): McpRuleView[] {
  return rules.filter(
    (rule) => rule.serverId === serverId && rule.kind === RULE_KIND_ALLOW && !rule.paused,
  );
}

export function approvalNoteOf(
  tool: McpToolView,
  rules: readonly McpRuleView[],
  serverId: string,
): ApprovalNote | null {
  if (tool.approvalState !== TOOL_APPROVAL_ALWAYS) return null;
  const allows = activeAllows(rules, serverId);
  if (allows.some((rule) => rule.pattern === tool.canonicalName)) {
    return APPROVAL_NOTE.TOOL_RULE;
  }
  if (allows.some((rule) => rule.pattern.endsWith(SERVER_RULE_WILDCARD))) {
    return APPROVAL_NOTE.SERVER_RULE;
  }
  return null;
}
