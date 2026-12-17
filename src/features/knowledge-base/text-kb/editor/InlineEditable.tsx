/**
 * 单个可编辑块的文字区域（contentEditable）。外部传入行内 Markdown，内部显示排好版的文字；
 * 只有内容来自外部（切换块、撤销、对方版本）时才重写 DOM，自己输入时不重写，保证光标不跳。
 */
import { createElement, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { isCaretAtEnd, isCaretAtStart, placeCaret, splitAtCaret } from "./caret";
import { domToInlineMarkdown, inlineMarkdownToHtml } from "./inlineDom";

export interface FocusRequest {
  id: string;
  at: "start" | "end";
  nonce: number;
}

export interface InlineEditableHandlers {
  onFocus: (id: string) => void;
  onText: (id: string, inlineMd: string) => void;
  onSplit: (id: string, before: string, after: string) => void;
  onMergePrevious: (id: string) => void;
  onIndent: (id: string, direction: 1 | -1) => void;
  onNavigate: (id: string, direction: 1 | -1) => void;
  /** 多行粘贴：按 Markdown 解析成多个块，插在光标处。 */
  onPasteBlocks: (id: string, before: string, after: string, text: string) => void;
  registerElement: (id: string, el: HTMLElement | null) => void;
}

interface InlineEditableProps extends InlineEditableHandlers {
  id: string;
  text: string;
  tag: "h3" | "h4" | "h5" | "h6" | "p" | "div";
  className: string;
  placeholder: string;
  focusRequest: FocusRequest | null;
}

const MULTILINE_RE = /\r?\n/;

export function InlineEditable(props: InlineEditableProps) {
  const { id, text, tag, className, placeholder, focusRequest } = props;
  const ref = useRef<HTMLElement | null>(null);
  const emitted = useRef<string | null>(null);
  const handlers = useRef(props);
  handlers.current = props;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || text === emitted.current) return;
    el.innerHTML = inlineMarkdownToHtml(text);
    emitted.current = text;
  }, [text]);

  useLayoutEffect(() => {
    if (focusRequest?.id === id && ref.current) placeCaret(ref.current, focusRequest.at);
  }, [focusRequest, id]);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const next = domToInlineMarkdown(el);
    emitted.current = next;
    handlers.current.onText(id, next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const el = ref.current;
    if (!el || event.nativeEvent.isComposing) return;
    const h = handlers.current;
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      document.execCommand("insertLineBreak");
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const parts = splitAtCaret(el);
      if (parts) h.onSplit(id, parts.before, parts.after);
      return;
    }
    if (event.key === "Backspace" && isCaretAtStart(el)) {
      event.preventDefault();
      h.onMergePrevious(id);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      h.onIndent(id, event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "ArrowUp" && isCaretAtStart(el)) {
      event.preventDefault();
      h.onNavigate(id, -1);
      return;
    }
    if (event.key === "ArrowDown" && isCaretAtEnd(el)) {
      event.preventDefault();
      h.onNavigate(id, 1);
      return;
    }
    if (mod && (event.key === "b" || event.key === "i")) {
      event.preventDefault();
      document.execCommand(event.key === "b" ? "bold" : "italic");
    }
  };

  const onPaste = (event: React.ClipboardEvent<HTMLElement>) => {
    event.preventDefault();
    const el = ref.current;
    const pasted = event.clipboardData.getData("text/plain");
    if (!el || !pasted) return;
    if (!MULTILINE_RE.test(pasted)) {
      document.execCommand("insertText", false, pasted);
      return;
    }
    const parts = splitAtCaret(el);
    if (parts) handlers.current.onPasteBlocks(id, parts.before, parts.after, pasted);
  };

  return createElement(tag, {
    ref: (el: HTMLElement | null) => {
      ref.current = el;
      handlers.current.registerElement(id, el);
    },
    contentEditable: true,
    suppressContentEditableWarning: true,
    role: "textbox",
    "aria-multiline": true,
    "data-placeholder": placeholder,
    "data-block-id": id,
    className: `${className} kb-editable outline-none`,
    onInput: emit,
    onKeyDown,
    onPaste,
    onFocus: () => handlers.current.onFocus(id),
  });
}
