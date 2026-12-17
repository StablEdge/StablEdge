/**
 * 「/」菜单选中能力后，把光标前的触发词（`/` + 过滤词）换成能力包裹，后面补一个空格并把
 * 光标放过去。和技能的 `insertSkill` 同一套替换规则：只替换真正的触发词。
 */
import type { CapabilityRef } from "../../../../entities/chat";
import { SKILL_TRIGGER_CHAR } from "../../../../components/Chat/chatInput/skillToken";
import { matchSkillTrigger } from "../../../../components/Chat/useChatAutocomplete";
import { createCapabilityChip } from "./capabilityChip";

/** 返回是否插入了（光标不在编辑区的文本里、前面没有触发词时不插）。 */
export function insertCapabilityAtTrigger(el: HTMLElement, ref: CapabilityRef): boolean {
  return insertChipAtTrigger(el, () => createCapabilityChip(ref));
}

/** 同上，包裹由调用方造（功力包 chip 也走这套替换规则）；只在确实要插时才调 `makeChip`。 */
export function insertChipAtTrigger(el: HTMLElement, makeChip: () => HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return false;
  const range = sel.getRangeAt(0);
  const node = range.startContainer;
  if (node.nodeType !== Node.TEXT_NODE || !el.contains(node)) return false;
  const text = node.textContent ?? "";
  const offset = range.startOffset;
  const before = text.slice(0, offset);
  const filter = matchSkillTrigger(before);
  if (filter === null) return false;
  const triggerIdx = before.length - filter.length - SKILL_TRIGGER_CHAR.length;
  const textNode = node as Text;
  const parent = textNode.parentNode;
  if (!parent) return false;
  textNode.textContent = before.slice(0, triggerIdx);
  const chip = makeChip();
  const space = document.createTextNode(` ${text.slice(offset)}`);
  if (textNode.textContent) {
    parent.insertBefore(chip, textNode.nextSibling);
    parent.insertBefore(space, chip.nextSibling);
  } else {
    parent.replaceChild(space, textNode);
    parent.insertBefore(chip, space);
  }
  // 光标落在补上的空格之后、原来光标后面的文字之前。
  const caret = document.createRange();
  caret.setStart(space, 1);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
  return true;
}
