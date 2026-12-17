/**
 * 导出条目 → Markdown 块：用户（含附件、系统轮）、助手回合（回复、方案、问答、子代理、工具）、
 * 压缩标记。只读段的 `content` 与少数展示用 metadata，metadata 已在 `projectForExport` 里按 `EXPORTED_METADATA_KEYS` 白名单过滤过。
 */
import type {
  ChatSegment,
  ImageAttachment,
  UserQuestionSpec,
  WorkerGroupData,
} from "../../../entities/chat/types";
import { midRoundDeliveryOf } from "../../../entities/chat/midRoundDelivery";
import { isSecretEnvKind } from "../../../entities/chat/secretInputKinds";
import { parseFileMarker } from "../../../components/Chat/chatInput/fileMarker";
import { getSegmentPlan, planToHistoryText } from "../../../stores/planHelpers";
import { isSystemTurn } from "../system-turn/systemTurn";
import {
  IMAGE_ATTACHMENTS_META_KEY,
  LEGACY_IMAGE_ATTACHMENTS_META_KEY,
  segmentHasAttachments,
} from "../system-turn/userSegmentProjection";
import type { AssistantItem, ExportItem } from "./collectSegments";
import { EXPORT_I18N, type ExportT } from "./constants";
import { stripDefinitionBlocks } from "./definitionStrip";
import { escapeInline, formatAttachment, safeMarkdownBody } from "./markdownSafe";
import { renderToolBlock, renderToolPermission } from "./renderToolBlock";

const FILE_MARKER_GLOBAL_RE = /<file:[^>]+>/g;
const CREDENTIAL_INPUT_KIND = "credential";
const LIST_SEPARATOR = ", ";
const ANSWER_SEPARATOR = "; ";

function imageAttachmentsOf(segment: ChatSegment): ImageAttachment[] {
  const meta = segment.metadata ?? {};
  const value: unknown =
    meta[IMAGE_ATTACHMENTS_META_KEY] ?? meta[LEGACY_IMAGE_ATTACHMENTS_META_KEY];
  return Array.isArray(value) ? (value as ImageAttachment[]) : [];
}

/** 正文里的 `<file:…>` 标签就地换成附件写法（默认只写文件名）。 */
function replaceFileMarkers(text: string): string {
  return text.replace(FILE_MARKER_GLOBAL_RE, (marker) => {
    const parsed = parseFileMarker(marker);
    return parsed ? formatAttachment(parsed.name, parsed.path) : marker;
  });
}

export function renderUser(segment: ChatSegment, t: ExportT): string {
  const raw = stripDefinitionBlocks(segment.content);
  const origin = segment.metadata?.systemOrigin;
  const systemOrigin = typeof origin === "string" && origin ? origin : undefined;
  const hasAttachments = segmentHasAttachments(segment);
  if (isSystemTurn({ role: "user", userText: raw, systemOrigin, hasAttachments })) {
    if (!raw.trim()) return "";
    const quoted = safeMarkdownBody(raw.trim())
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
    // 轮中送达与界面提示条一致：标出它是在本轮还没结束时送达的。
    const heading = midRoundDeliveryOf(segment) ? EXPORT_I18N.systemMidRound : EXPORT_I18N.system;
    return `### ${t(heading)}\n\n${quoted}`;
  }
  const text = replaceFileMarkers(raw);
  const lines = [`### ${t(EXPORT_I18N.user)}`, ""];
  if (text.trim()) lines.push(safeMarkdownBody(text.trim()));
  const images = imageAttachmentsOf(segment).map((img) => formatAttachment(img.name, img.path));
  if (images.length > 0) {
    if (text.trim()) lines.push("");
    lines.push(t(EXPORT_I18N.attachments, { files: images.join(LIST_SEPARATOR) }));
  }
  return lines.join("\n");
}

interface AnswerItem {
  question_id?: string;
  selected?: unknown;
  free_text?: unknown;
}

function parseAnswers(answer: unknown): AnswerItem[] | null {
  if (typeof answer !== "string" || !answer) return null;
  try {
    const parsed = JSON.parse(answer) as { answers?: AnswerItem[] };
    return Array.isArray(parsed.answers) ? parsed.answers : null;
  } catch {
    return null;
  }
}

function isSecretQuestion(spec: UserQuestionSpec): boolean {
  return spec.inputKind === CREDENTIAL_INPUT_KIND || isSecretEnvKind(spec.inputKind);
}

function answerText(spec: UserQuestionSpec, item: AnswerItem | undefined, t: ExportT): string {
  if (isSecretQuestion(spec)) return t(EXPORT_I18N.answerSecret);
  if (!item) return t(EXPORT_I18N.answerNone);
  const selected = Array.isArray(item.selected) ? item.selected.map(String) : [];
  const free = typeof item.free_text === "string" ? item.free_text.trim() : "";
  const parts = [...selected, free].filter(Boolean).map(escapeInline);
  return parts.length > 0 ? parts.join(ANSWER_SEPARATOR) : t(EXPORT_I18N.answerNone);
}

export function renderAskQuestion(segment: ChatSegment, t: ExportT): string {
  const meta = segment.metadata ?? {};
  const questions: UserQuestionSpec[] = Array.isArray(meta.questions)
    ? (meta.questions as UserQuestionSpec[])
    : [{ id: "q1", question: String(meta.question ?? ""), options: [], allowMultiple: false }];
  const answers = parseAnswers(meta.answer);
  const lines: string[] = [];
  questions.forEach((spec, index) => {
    lines.push(`> **${t(EXPORT_I18N.question)}** ${escapeInline(spec.question ?? "")}`);
    const options = (spec.options ?? []).map((opt) => escapeInline(opt.label)).filter(Boolean);
    if (options.length > 0) lines.push(`> ${options.map((o) => `- ${o}`).join("\n> ")}`);
    const item = answers?.find((a) => a.question_id === spec.id) ?? answers?.[index];
    const value =
      answers || isSecretQuestion(spec)
        ? answerText(spec, item, t)
        : meta.answerExpired
          ? t(EXPORT_I18N.answerExpired)
          : t(EXPORT_I18N.answerNone);
    lines.push(`> **${t(EXPORT_I18N.answer)}** ${value}`, "");
  });
  return lines.join("\n").trim();
}

export function renderWorkerGroup(segment: ChatSegment, t: ExportT): string {
  const group = segment.metadata?.workerGroup as WorkerGroupData | undefined;
  const blocks = (group?.workers ?? []).map((worker) => {
    const title = escapeInline(worker.title || worker.id);
    const head = `**${t(EXPORT_I18N.subagent, { title })}** (${worker.status})`;
    const answer = worker.answer?.trim();
    return [
      head,
      "",
      answer ? safeMarkdownBody(answer) : `*${t(EXPORT_I18N.subagentNoAnswer)}*`,
    ].join("\n");
  });
  return blocks.join("\n\n");
}

function renderAssistantItem(item: AssistantItem, t: ExportT): string | null {
  if (item.kind === "tool") return renderToolBlock(item.pair, t);
  const seg = item.segment;
  switch (seg.segType) {
    case "assistant_final":
    case "harness_summary":
      return seg.content.trim()
        ? safeMarkdownBody(stripDefinitionBlocks(seg.content).trim())
        : null;
    case "plan": {
      const plan = getSegmentPlan(seg);
      const text = plan ? planToHistoryText(plan) : seg.content.trim();
      return text ? safeMarkdownBody(text) : null;
    }
    case "ask_question":
      return renderAskQuestion(seg, t);
    case "worker_group":
      return renderWorkerGroup(seg, t) || null;
    case "tool_permission":
      return renderToolPermission(seg, t);
    default:
      return null;
  }
}

function renderCompact(segment: ChatSegment, originalMissing: boolean, t: ExportT): string {
  if (!originalMissing) return `---\n\n*${t(EXPORT_I18N.compacted)}*\n\n---`;
  const body = safeMarkdownBody(segment.content.trim());
  return [`> ${t(EXPORT_I18N.summaryOnly)}`, "", body].join("\n");
}

export function renderItem(item: ExportItem, t: ExportT): string {
  if (item.kind === "user") return renderUser(item.segment, t);
  if (item.kind === "compact") return renderCompact(item.segment, item.originalMissing, t);
  const parts = item.items
    .map((part) => renderAssistantItem(part, t))
    .filter((part): part is string => !!part);
  if (parts.length === 0) return "";
  return [`### ${t(EXPORT_I18N.assistant)}`, "", parts.join("\n\n")].join("\n");
}
