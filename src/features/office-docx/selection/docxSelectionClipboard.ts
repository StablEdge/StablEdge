/**
 * 跨段复制的剪贴板内容：纯文本、带格式（HTML，粘到 Word / WPS 保留字体、加粗、颜色等）、对话引用。
 * 全部从 model 生成，不读 DOM：跨页段落在页面上有两份副本，DOM 取字会重复。
 */
import {
  buildOfficeReference,
  OFFICE_REF_MIME,
  serializeOfficeRef,
} from "../../../components/Chat/chatInput";
import type { OfficeReference } from "../../../entities/chat";
import type { DocxBlock, DocxRun } from "../../../generated/commands";
import type { DocxModel } from "../model/docxModel";
import { wireBlockRange, type DocxWireIdOf } from "../ui/docxCopyOfficeRef";
import { colorValue, fontSizeValue } from "../ui/docxRenderStyles";
import { DOCX_COPY_CELL_SEPARATOR, DOCX_COPY_PARAGRAPH_SEPARATOR } from "./docxSelectionConstants";
import { paragraphText, rangeSlices, type DocxParagraphSlice } from "./docxSelectionModel";
import type { DocxRange } from "./docxSelectionTypes";

type DocxTableModel = Extract<DocxBlock, { kind: "table" }>;

export const DOCX_CLIPBOARD_MIME = {
  PLAIN: "text/plain",
  HTML: "text/html",
  OFFICE_REF: OFFICE_REF_MIME,
} as const;

const HEX_COLOR = /^[0-9a-f]{6}$/i;
const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

export interface DocxClipboardContext {
  path: string;
  workspaceRoot: string | null;
  /** key → 对外的段落 id（对话引用里给智能体用）；本地未保存的新段为 null。 */
  wireIdOf: DocxWireIdOf;
}

export interface DocxClipboardPayload {
  plain: string;
  html: string;
  /** 序列化好的对话引用；范围里没有磁盘上已有的正文段落时为 null（只复制文字）。 */
  reference: string | null;
  /** 同一份引用的对象形态：「引用到对话」直接插进输入框用。 */
  officeRef: OfficeReference | null;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

function runCss(run: DocxRun): string {
  const style = run.style;
  const parts: string[] = [];
  if (style.bold) parts.push("font-weight:bold");
  if (style.italic) parts.push("font-style:italic");
  if (style.underline) parts.push("text-decoration:underline");
  if (style.color && HEX_COLOR.test(style.color)) parts.push(`color:${colorValue(style.color)}`);
  if (style.fontFamily) parts.push(`font-family:'${style.fontFamily.replace(/'/g, "")}'`);
  const size = fontSizeValue(style.sizeHalfPt);
  if (size) parts.push(`font-size:${size}`);
  return parts.join(";");
}

/** 段落的 [from, to) 按 run 切开；run.text 就是最终版文字，拼起来等于段落文字。 */
function sliceRuns(slice: DocxParagraphSlice): Array<{ run: DocxRun; text: string }> {
  const pieces: Array<{ run: DocxRun; text: string }> = [];
  let offset = 0;
  for (const run of slice.block.runs) {
    const start = offset;
    offset += run.text.length;
    const from = Math.max(slice.from, start);
    const to = Math.min(slice.to, offset);
    if (to > from) pieces.push({ run, text: run.text.slice(from - start, to - start) });
  }
  return pieces;
}

function paragraphHtml(slice: DocxParagraphSlice): string {
  const body = sliceRuns(slice)
    .map(({ run, text }) => {
      const css = runCss(run);
      const escaped = escapeHtml(text).replace(/\n/g, "<br>");
      return css ? `<span style="${css}">${escaped}</span>` : escaped;
    })
    .join("");
  return `<p>${body || "<br>"}</p>`;
}

function tablePlain(block: DocxTableModel): string {
  return block.rows
    .map((row) => row.cells.map((cell) => cell.text).join(DOCX_COPY_CELL_SEPARATOR))
    .join(DOCX_COPY_PARAGRAPH_SEPARATOR);
}

function tableHtml(block: DocxTableModel): string {
  const rows = block.rows
    .map(
      (row) =>
        `<tr>${row.cells
          .map((cell) => {
            const span = cell.gridSpan && cell.gridSpan > 1 ? ` colspan="${cell.gridSpan}"` : "";
            return `<td${span}>${escapeHtml(cell.text).replace(/\n/g, "<br>")}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("");
  return `<table border="1" style="border-collapse:collapse">${rows}</table>`;
}

export function buildDocxClipboard(
  model: DocxModel,
  range: DocxRange,
  context: DocxClipboardContext,
): DocxClipboardPayload {
  const slices = rangeSlices(model, range);
  const plain = slices
    .map((slice) => (slice.kind === "table" ? tablePlain(slice.block) : paragraphTextOf(slice)))
    .join(DOCX_COPY_PARAGRAPH_SEPARATOR);
  const html = slices
    .map((slice) => (slice.kind === "table" ? tableHtml(slice.block) : paragraphHtml(slice)))
    .join("");
  const paragraphs = slices.filter((slice) => slice.kind === "paragraph");
  const first = paragraphs[0];
  const last = paragraphs[paragraphs.length - 1];
  // 与段内复制同一规则：两端是本地新段时向里收，全是新段时不写引用。
  const ids = wireBlockRange(
    paragraphs.map((slice) => slice.block.id),
    context.wireIdOf,
  );
  const officeRef =
    first && last && ids
      ? buildOfficeReference({
          absPath: context.path,
          kind: "docx",
          workspaceRoot: context.workspaceRoot,
          // 与段内复制（copyAsOfficeRef）同口径：引用里放涉及段落的整段文字。
          text: paragraphs
            .map((slice) => paragraphText(slice.block))
            .join(DOCX_COPY_PARAGRAPH_SEPARATOR),
          locator: {
            kind: "docx",
            // 块序号从 1 起，与纸面上的 data-docx-block-index 同口径。
            startBlock: first.index + 1,
            endBlock: last.index + 1,
            ...ids,
          },
        })
      : null;
  const reference = officeRef ? serializeOfficeRef(officeRef) : null;
  return { plain, html, reference, officeRef };
}

function paragraphTextOf(slice: DocxParagraphSlice): string {
  return paragraphText(slice.block).slice(slice.from, slice.to);
}

/** 接收框里放的选中文字：只给读屏、输入法定位用，到上限就停（全选长文档时不拼整篇）。 */
export function selectionPlainPreview(model: DocxModel, range: DocxRange, max: number): string {
  let text = "";
  for (const slice of rangeSlices(model, range)) {
    if (text) text += DOCX_COPY_PARAGRAPH_SEPARATOR;
    text += slice.kind === "table" ? tablePlain(slice.block) : paragraphTextOf(slice);
    if (text.length >= max) return text.slice(0, max);
  }
  return text;
}

/** 写进 copy / cut 事件的剪贴板。 */
export function writeDocxClipboard(data: DataTransfer, payload: DocxClipboardPayload): void {
  data.setData(DOCX_CLIPBOARD_MIME.PLAIN, payload.plain);
  if (payload.html) data.setData(DOCX_CLIPBOARD_MIME.HTML, payload.html);
  if (payload.reference) data.setData(DOCX_CLIPBOARD_MIME.OFFICE_REF, payload.reference);
}

/**
 * 右键菜单里的复制：不是 copy 事件，借 execCommand("copy") 触发一次，
 * 在捕获阶段先接住写入 payload。不截断传播：window 上的剪贴板旁路（右键「粘贴」靠它还原
 * 对话引用）要在冒泡阶段看到这次写入；编辑器自己的 copy 处理见到 defaultPrevented 就不再写。
 */
export function copyByCommand(payload: DocxClipboardPayload): boolean {
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault();
    if (event.clipboardData) writeDocxClipboard(event.clipboardData, payload);
  };
  document.addEventListener("copy", onCopy, { capture: true });
  try {
    return document.execCommand("copy");
  } finally {
    document.removeEventListener("copy", onCopy, { capture: true });
  }
}
