/**
 * 把一段听写结果写进输入框（contentEditable）：光标在框内就插在光标处，否则接在末尾；
 * 插完把光标放到新文字后面。不发送，发送仍由用户确认。
 */

/** 前后都是拉丁字母或数字时补一个空格（中文等不补）。 */
const WORD_CHAR = /[A-Za-z0-9]/;

function needsGap(before: string, text: string): boolean {
  const last = before.slice(-1);
  return WORD_CHAR.test(last) && WORD_CHAR.test(text.charAt(0));
}

function caretRange(editable: HTMLElement): Range | null {
  const selection = editable.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return editable.contains(range.startContainer) ? range : null;
}

/** 光标之前的纯文本，用来判断要不要补空格。 */
function textBefore(editable: HTMLElement, range: Range | null): string {
  if (!range) return editable.textContent ?? "";
  const probe = editable.ownerDocument.createRange();
  probe.selectNodeContents(editable);
  probe.setEnd(range.startContainer, range.startOffset);
  return probe.toString();
}

export function insertDictationText(editable: HTMLElement, text: string): Text | null {
  const value = text.trim();
  if (!value) return null;
  const range = caretRange(editable);
  const node = editable.ownerDocument.createTextNode(
    needsGap(textBefore(editable, range), value) ? ` ${value}` : value,
  );
  if (range) {
    range.deleteContents();
    range.insertNode(node);
  } else {
    editable.appendChild(node);
  }
  const selection = editable.ownerDocument.getSelection();
  if (selection) {
    const after = editable.ownerDocument.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    selection.removeAllRanges();
    selection.addRange(after);
  }
  return node;
}
