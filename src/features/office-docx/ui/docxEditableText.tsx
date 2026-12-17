import { twipsToPx } from "./docxLayout";

const WORD_DEFAULT_TAB_STOP_TWIPS = 720;

export function renderTextWithTabs(text: string) {
  const parts = text.split(/(\t)/g);
  return parts.map((part, index) =>
    part === "\t" ? (
      <span
        key={`tab-${index}`}
        data-docx-tab=""
        contentEditable={false}
        style={{ display: "inline-block", width: twipsToPx(WORD_DEFAULT_TAB_STOP_TWIPS) }}
      />
    ) : (
      part
    ),
  );
}

/**
 * 从可编辑段落 DOM 还原纯文本：把定宽 tab 占位 span 还原成 \t、跳过编号前缀 span，
 * 跳过被删文字（data-docx-deleted）与修订标记（data-docx-review-mark），读回保持最终版口径。
 * 注音字（data-docx-ruby-text）不是正文（正文只算被注字，见 docxRuby），也跳过。
 * 自算断行插的换行（br[data-docx-line-break]）只是排版断点，不读成 \n。
 * 不能直接用 innerText —— 空的 tab 占位 span 不贡献字符，会导致编辑失焦后 tab 间距丢失。
 */
export function readEditableText(root: HTMLElement): string {
  let out = "";
  root.childNodes.forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? "";
    } else if (node instanceof HTMLElement) {
      if (node.tagName === "BR") out += node.dataset.docxLineBreak !== undefined ? "" : "\n";
      else if (node.dataset.docxTab !== undefined) out += "\t";
      else if (
        node.dataset.docxNumbering !== undefined ||
        node.dataset.docxDeleted !== undefined ||
        node.dataset.docxReviewMark !== undefined ||
        node.dataset.docxAnchor !== undefined ||
        node.dataset.docxRubyText !== undefined
      ) {
        // 编号前缀、被删文字、段落标记符号、锚定对象（文本框内容另有归属）、注音字都不属于最终版正文，跳过
      } else {
        out += readEditableText(node);
      }
    }
  });
  return out;
}
