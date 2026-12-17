/**
 * 把撤回的消息原文写回输入框：marker 还原成 chip（与编辑已发送气泡同一套），
 * 开头的引用块交还给输入框的引用状态；输入框已有草稿时接在草稿后面，不覆盖。
 */
import {
  hydrateEditable,
  mergeAttachedFiles,
  serializeEditable,
  type AttachedFile,
  type ChipHints,
} from "../../components/Chat/chatInput";
import { splitLeadingQuoteBlock } from "../../components/Chat/messageText";
import { stripNul } from "../../shared/format/nulChar";
import { dropTrailingBreak } from "./composer/composerLines";

const DRAFT_SEPARATOR = "\n";
const QUOTE_SEPARATOR = "\n\n";

export interface ComposerFillResult {
  /** 从 `<file:...>` marker 还原出的附件，调用方追加进本输入框的附件状态。 */
  files: AttachedFile[];
  /** 开头的 `{quote}` 引用块正文；没有时为空串。 */
  quote: string;
}

export function fillComposerWithText(
  el: HTMLElement,
  text: string,
  hints?: ChipHints,
): ComposerFillResult {
  const { quote, rest } = splitLeadingQuoteBlock(text);
  const scratch = document.createElement("div");
  const files = hydrateEditable(scratch, rest, hints);
  const draft = serializeEditable(el);
  if (!draft.trim()) {
    el.replaceChildren(...Array.from(scratch.childNodes));
    return { files, quote };
  }
  if (scratch.childNodes.length > 0) {
    // 草稿末尾那个 `<br>` 不占行，接在它后面会变成真换行、多出一行空行：先去掉再按需补换行。
    const tail = dropTrailingBreak(el) ? serializeEditable(el) : draft;
    if (!tail.endsWith(DRAFT_SEPARATOR)) el.appendChild(document.createTextNode(DRAFT_SEPARATOR));
    el.append(...Array.from(scratch.childNodes));
  }
  return { files, quote };
}

/** 已有引用时把撤回的引用接在后面，两段都保留。 */
export function mergeQuotedText(current: string, quote: string): string {
  if (!quote) return current;
  return current.trim() ? `${current}${QUOTE_SEPARATOR}${quote}` : quote;
}

/** 实现下沉到附件类型旁（chatInput/chipFactory），插件包裹附件也用它；这里照旧转出。 */
export { mergeAttachedFiles };

export interface ComposerFillSinks {
  setAttachedFiles: (update: (prev: AttachedFile[]) => AttachedFile[]) => void;
  setQuotedText: (update: (prev: string) => string) => void;
  /** 回填后按 DOM 重算 rawText，发送按钮与草稿持久化都看它。 */
  syncFromDom: () => string;
}

/**
 * 输入框回填的完整流程；空串（撤回没拿到原文）什么都不做，不能清掉草稿。
 * 旧对话存下的原文可能夹带 NUL：序列化出口虽会再剥一次，但引用状态不经过它，
 * 且留在 DOM 里的不可见字符会让光标位置与字数对不上，所以进输入框前就剥掉。
 */
export function applyComposerFill(
  el: HTMLElement | null,
  text: string,
  sinks: ComposerFillSinks,
  hints?: ChipHints,
): void {
  const clean = stripNul(text);
  if (!el || !clean) return;
  const { files, quote } = fillComposerWithText(el, clean, hints);
  if (files.length) sinks.setAttachedFiles((prev) => mergeAttachedFiles(prev, files));
  if (quote) sinks.setQuotedText((prev) => mergeQuotedText(prev, quote));
  sinks.syncFromDom();
  requestAnimationFrame(() => placeCaretAtEnd(el));
}

export function placeCaretAtEnd(el: HTMLElement): void {
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}
