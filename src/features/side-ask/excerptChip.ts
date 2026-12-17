import { tChat } from "../../i18n/t";
import {
  EXCERPT_REF_ATTR,
  collapseWhitespace,
  serializeExcerptRef,
  type ExcerptReference,
} from "./excerptReference";
import { USER_QUESTION_SVG_HTML } from "./userQuestionIcon";
import {
  CHIP_CLOSE_CLASS,
  CHIP_EDITABLE_CLASS,
  CHIP_NEUTRAL_CLASS,
} from "../../components/Chat/chatInput/chatInputClasses";

/** 中性灰：与其它 chip 同一骨架，表面 / 边框 / 文字都走语义 token。 */
export const EXCERPT_CHIP_CLASS = `${CHIP_NEUTRAL_CLASS} cursor-pointer`;
export const EXCERPT_TEXT_CLASS = "truncate max-w-xs";
const TOOLTIP_MAX_CHARS = 600;

/** 小框里显示选中的文字；超长没带正文时显示来源与字数。 */
export function excerptLabel(ref: ExcerptReference): string {
  if (ref.text) return collapseWhitespace(ref.text);
  return tChat("excerpt.label", {
    title: ref.title || tChat("excerpt.untitled"),
    count: ref.chars.toLocaleString(),
  });
}

/** 悬停只展示选中的文字。 */
export function excerptTooltip(ref: ExcerptReference): string {
  const text = ref.text.trim();
  if (!text) return excerptLabel(ref);
  return text.length > TOOLTIP_MAX_CHARS ? `${text.slice(0, TOOLTIP_MAX_CHARS)}…` : text;
}

/** 输入框里的片段引用 chip：点主体在原对话里定位，点 × 移除并让输入框重新同步。 */
export function createExcerptChip(ref: ExcerptReference): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(EXCERPT_REF_ATTR, serializeExcerptRef(ref));
  chip.contentEditable = "false";
  chip.className = `${CHIP_NEUTRAL_CLASS} ${CHIP_EDITABLE_CLASS}`;
  chip.title = excerptTooltip(ref);

  const icon = document.createElement("span");
  icon.className = "inline-flex shrink-0 pointer-events-none";
  icon.innerHTML = USER_QUESTION_SVG_HTML;
  chip.appendChild(icon);

  const name = document.createElement("span");
  name.className = `${EXCERPT_TEXT_CLASS} pointer-events-none`;
  name.textContent = excerptLabel(ref);
  chip.appendChild(name);

  const close = document.createElement("span");
  close.className = CHIP_CLOSE_CLASS;
  close.innerHTML = "&times;";
  chip.appendChild(close);

  chip.addEventListener("click", (event) => {
    if (chip.parentElement?.getAttribute("aria-readonly") === "true") return;
    event.stopPropagation();
    if (event.target === close) {
      const editable = chip.parentElement;
      chip.remove();
      editable?.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    void import("./revealExcerpt").then(({ revealExcerptSource }) => revealExcerptSource(ref));
  });
  return chip;
}
