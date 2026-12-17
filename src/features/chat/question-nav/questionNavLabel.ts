/**
 * 问题导航条目的展示文字：把用户消息里的内联标记（附件、代码 / Office 引用、片段、终端、标注、
 * 对话 / 网页 / 子代理引用、「/」能力引用）去掉，只留正文；带图片或附件时由调用方在前面加「[图片]」「[附件]」。
 *
 * 标记族与 `chatInput/hydrateEditable.ts` 的 TOKEN_RE、`UserMessageContent.tsx` 的切分正则同源；
 * 文件标记的解析复用 `parseFileMarker`，图片判定复用 `isImageFile`（文件类型注册表）。
 * Host 索引只给前 300 字，末尾可能留下被截断的半个标记，也一并去掉。
 */
import { parseFileMarker } from "../../../components/Chat/chatInput/fileMarker";
import { isImageFile } from "../../../components/Chat/fileKindUtils";
import { CAPABILITY_MARKER_TAG_SOURCE } from "../capability-mention/ref/constants";

const MARKER_HEAD = `<(?:office-ref|ref|file|excerpt|terminal|annotations|conversation|page|subagent|${CAPABILITY_MARKER_TAG_SOURCE}):[^>]*`;
const INLINE_MARKER_RE = new RegExp(`${MARKER_HEAD}>`, "g");
const TRUNCATED_MARKER_RE = new RegExp(`${MARKER_HEAD}$`);
const FILE_MARKER_PREFIX = "<file:";
const WHITESPACE_RE = /\s+/g;

export const QUESTION_ATTACHMENT_KIND = { IMAGE: "image", FILE: "file" } as const;
export type QuestionAttachmentKind =
  (typeof QUESTION_ATTACHMENT_KIND)[keyof typeof QUESTION_ATTACHMENT_KIND];

export interface QuestionNavLabelParts {
  /** 去掉标记、压平空白后的正文；可能为空串。 */
  text: string;
  /** 含图片优先标成图片，其次是其他附件；没有附件时为 null。 */
  attachment: QuestionAttachmentKind | null;
}

function attachmentOf(marker: string): QuestionAttachmentKind | null {
  if (!marker.startsWith(FILE_MARKER_PREFIX)) return null;
  const file = parseFileMarker(marker);
  if (!file) return QUESTION_ATTACHMENT_KIND.FILE;
  return !file.isDirectory && isImageFile(file.name)
    ? QUESTION_ATTACHMENT_KIND.IMAGE
    : QUESTION_ATTACHMENT_KIND.FILE;
}

export function questionNavLabelParts(content: string): QuestionNavLabelParts {
  let attachment: QuestionAttachmentKind | null = null;
  const note = (marker: string) => {
    const kind = attachmentOf(marker);
    if (kind === QUESTION_ATTACHMENT_KIND.IMAGE || (kind && !attachment)) attachment = kind;
    return " ";
  };
  const text = content
    .replace(INLINE_MARKER_RE, note)
    .replace(TRUNCATED_MARKER_RE, (marker) => {
      // 截断的半个标记解析不出文件名，只能确定它是附件。
      if (marker.startsWith(FILE_MARKER_PREFIX) && !attachment) {
        attachment = QUESTION_ATTACHMENT_KIND.FILE;
      }
      return " ";
    })
    .replace(WHITESPACE_RE, " ")
    .trim();
  return { text, attachment };
}

/** 拼出条目文字：`[图片] 正文`；正文为空时只剩标签，两者都没有时用 `emptyLabel`。 */
export function formatQuestionNavLabel(
  parts: QuestionNavLabelParts,
  tags: Record<QuestionAttachmentKind, string>,
  emptyLabel: string,
): string {
  const tag = parts.attachment ? tags[parts.attachment] : "";
  if (tag && parts.text) return `${tag} ${parts.text}`;
  return tag || parts.text || emptyLabel;
}
