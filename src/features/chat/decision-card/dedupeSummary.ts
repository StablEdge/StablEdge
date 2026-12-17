import type { ReactNode } from "react";

/**
 * 卡片「标题 · 摘要」去重（设计稿 schedule-card-slim 其他卡片盘点 A③，用户 12-01 定）。
 *
 * 摘要常由 Agent 填的 `action_name` 兜底，开头会复述动作词，如标题「修改记忆」配摘要
 * 「修改记忆：项目约定」，提醒条上就成了「修改记忆 · 修改记忆：项目约定」。这里把摘要开头
 * 与标题相同、且后面紧跟分隔符的那一段去掉；整句等于标题时摘要为空。
 * 提醒条、卡头、结局行、待确定面板镜像行共用这一份。
 */

/** 标题后面跟着这些字符才算复述：中英冒号、间隔点、破折号、竖线、空白。 */
const LEADING_SEPARATOR = /^[\s:：·・|｜\-–—]+/u;

function sameText(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
}

export function dedupeSummary(title: string, summary: string): string {
  const head = title.trim();
  const text = summary.trim();
  if (!head || !text) return text;
  if (sameText(head, text)) return "";
  if (text.length <= head.length || !sameText(text.slice(0, head.length), head)) return text;
  const rest = text.slice(head.length);
  const stripped = rest.replace(LEADING_SEPARATOR, "");
  // 只有标题后紧跟分隔符才算复述：「新建对话」配「新建对话记录.md」不能截成「记录.md」。
  return stripped !== rest && stripped ? stripped : text;
}

/** 组件里标题、摘要可能是节点：两者都是字符串时才去重，否则原样返回摘要。 */
export function dedupeSummaryNode(title: ReactNode, summary: ReactNode): ReactNode {
  return typeof title === "string" && typeof summary === "string"
    ? dedupeSummary(title, summary)
    : summary;
}
