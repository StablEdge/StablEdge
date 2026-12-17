/**
 * 工具调用块：`<details><summary>工具名</summary>` 折叠，参数与结果一律放进动态长度的代码围栏，
 * 超长时截断并注明原长。参数能解析成 JSON 时先按结构脱敏再序列化。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { redactCredentialValue, redactCredentials } from "../../../platform/redact";
import type { ToolPair } from "./collectSegments";
import {
  EXPORT_I18N,
  TOOL_ARGS_MAX_CHARS,
  TOOL_PERMISSION_STATUS,
  TOOL_RESULT_MAX_CHARS,
  type ExportT,
} from "./constants";
import { escapeHtml, escapeInline, fenced, truncateChars, truncatedNote } from "./markdownSafe";

const JSON_INDENT = 2;

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed || !/^[[{]/.test(trimmed)) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}

/** 脱敏后的文本与围栏语言：JSON 结构化脱敏后重新缩进，否则按文本脱敏。 */
export function redactToolText(text: string): { text: string; lang: string } {
  const parsed = parseJson(text);
  if (parsed.ok) {
    return {
      text: JSON.stringify(redactCredentialValue(parsed.value), null, JSON_INDENT),
      lang: "json",
    };
  }
  return { text: redactCredentials(text), lang: "" };
}

function fencedSection(label: string, raw: string, max: number, t: ExportT): string[] {
  const { text, lang } = redactToolText(raw);
  const cut = truncateChars(text, max);
  const lines = [`**${label}**`, "", fenced(cut.text, lang)];
  if (cut.originalLength !== null) lines.push("", truncatedNote(t, cut.originalLength));
  return lines;
}

function toolNameOf(pair: ToolPair): string {
  return pair.call?.toolName || pair.result?.toolName || "tool";
}

export function renderToolBlock(pair: ToolPair, t: ExportT): string {
  const name = toolNameOf(pair);
  const lines = [
    "<details>",
    `<summary>${escapeHtml(t(EXPORT_I18N.tool, { name }))}</summary>`,
    "",
  ];
  if (pair.call?.content.trim()) {
    lines.push(
      ...fencedSection(t(EXPORT_I18N.toolArgs), pair.call.content, TOOL_ARGS_MAX_CHARS, t),
      "",
    );
  }
  if (pair.result) {
    lines.push(
      ...fencedSection(t(EXPORT_I18N.toolResult), pair.result.content, TOOL_RESULT_MAX_CHARS, t),
      "",
    );
  } else {
    lines.push(`*${t(EXPORT_I18N.toolResultMissing)}*`, "");
  }
  lines.push("</details>");
  return lines.join("\n");
}

/** 工具审批：只写一行结论；待定 / 失效的不写。 */
export function renderToolPermission(segment: ChatSegment, t: ExportT): string | null {
  const meta = segment.metadata ?? {};
  const name = escapeInline(typeof meta.toolName === "string" ? meta.toolName : "");
  if (meta.status === TOOL_PERMISSION_STATUS.approved) {
    return `> ${t(EXPORT_I18N.permissionApproved, { name })}`;
  }
  if (meta.status === TOOL_PERMISSION_STATUS.denied) {
    return `> ${t(EXPORT_I18N.permissionDenied, { name })}`;
  }
  return null;
}
