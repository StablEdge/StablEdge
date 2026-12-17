/**
 * 对话导出 Markdown 的纯函数入口：页眉 + 全部条目，最后整篇跑一遍凭据档脱敏
 * （不遮邮箱、不遮用户目录，见 `platform/redact.ts` 的 `redactCredentials`）。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { redactCredentials } from "../../../platform/redact";
import { collectExportItems } from "./collectSegments";
import { EXPORT_I18N, type ExportT } from "./constants";
import { escapeInline } from "./markdownSafe";
import { renderItem } from "./renderBlocks";

export interface ExportMarkdownInput {
  title: string;
  segments: ChatSegment[];
  now: Date;
  t: ExportT;
  /** 分叉来源的父对话标题；不是分叉对话时为空。 */
  forkedFromTitle?: string | null;
  /**
   * 导出时仍在流式中的回合 id：它的段只是半截，不导出，页眉注明对话仍在进行。
   * 没有在途流时为空。
   */
  streamingTurnId?: string | null;
}

function renderHeader(input: ExportMarkdownInput): string {
  const { t } = input;
  const title = input.title.trim() || t(EXPORT_I18N.untitled);
  const lines = [`# ${escapeInline(title)}`, ""];
  lines.push(`- ${t(EXPORT_I18N.exportedAt, { time: input.now.toLocaleString() })}`);
  if (input.forkedFromTitle !== undefined && input.forkedFromTitle !== null) {
    const parent = input.forkedFromTitle.trim() || t(EXPORT_I18N.untitled);
    lines.push(`- ${t(EXPORT_I18N.forkedFrom, { title: escapeInline(parent) })}`);
  }
  if (input.streamingTurnId) lines.push(`- ${t(EXPORT_I18N.streaming)}`);
  return lines.join("\n");
}

export function exportThreadToMarkdown(input: ExportMarkdownInput): string {
  const items = collectExportItems(input.segments, { excludeTurnId: input.streamingTurnId });
  const blocks = [renderHeader(input)];
  for (const item of items) {
    const block = renderItem(item, input.t);
    if (block) blocks.push(block);
  }
  return `${redactCredentials(blocks.join("\n\n"))}\n`;
}
