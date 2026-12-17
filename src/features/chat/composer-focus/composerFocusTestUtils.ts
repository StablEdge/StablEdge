/**
 * composer-focus 测试共用：可手动触发的「输入框重新显示」、按 `hidden` 判定的版面探针、
 * 登记到真实输入框登记表里的假输入框。只给测试 import。
 */
import { act } from "@testing-library/react";
import { trackEditableCaret } from "../../../components/Chat/chatInput/caretInsert";
import { registerComposerRoot } from "../composerRoots";
import { registerDraftComposer } from "../plugin-chip/pluginChipDraftRoots";
import type { DisplayWatcherFactory } from "./displayWatcher";
import type { DisplayProbe } from "./focusGuard";

/** jsdom 没有布局：连着文档、且没有祖先带 `hidden` 就算显示着。 */
export const testIsDisplayed: DisplayProbe = (el) => el.isConnected && !el.closest("[hidden]");

/** 手动触发的显示监听：`show(el)` 只对正被监听的元素回调，和 ResizeObserver 一样。 */
export function createManualDisplay(): {
  factory: DisplayWatcherFactory;
  show: (el: Element) => void;
  isWatched: (el: Element) => boolean;
  disposed: () => boolean;
} {
  const watched = new Set<Element>();
  let onShown: ((el: Element) => void) | null = null;
  let wasDisposed = false;
  return {
    factory: (next) => {
      onShown = next;
      return {
        watch: (el) => watched.add(el),
        unwatch: (el) => watched.delete(el),
        dispose: () => {
          wasDisposed = true;
          watched.clear();
        },
      };
    },
    show: (el) => {
      if (!watched.has(el)) return;
      act(() => onShown?.(el));
    },
    isWatched: (el) => watched.has(el),
    disposed: () => wasDisposed,
  };
}

const cleanups: Array<() => void> = [];

export interface TestComposerOptions {
  /** 有 threadId 登记到 `composerRoots`，没有登记为新对话草稿。 */
  threadId?: string;
  text?: string;
  parent?: HTMLElement;
}

/**
 * 建一个登记过的输入框（contenteditable 的 div）；`cleanupComposers()` 统一注销。
 * 和真实输入框一样记住最后一次光标（`useChatAttachments` 对输入框装 `trackEditableCaret`）。
 */
export function makeComposer(opts: TestComposerOptions = {}): HTMLDivElement {
  const el = document.createElement("div");
  el.setAttribute("contenteditable", "true");
  el.textContent = opts.text ?? "你好世界";
  (opts.parent ?? document.body).appendChild(el);
  const getRoot = () => el;
  cleanups.push(
    opts.threadId
      ? registerComposerRoot(opts.threadId, getRoot)
      : registerDraftComposer(getRoot, true),
    trackEditableCaret(el),
  );
  return el;
}

/** 建一个容器（对话工作区、对话视图）挂到 body 上。 */
export function makeContainer(attrs: Record<string, string> = {}): HTMLDivElement {
  const el = document.createElement("div");
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  document.body.appendChild(el);
  return el;
}

export function cleanupComposers(): void {
  for (const cleanup of cleanups.splice(0)) cleanup();
}

/**
 * 把光标放在输入框首个文本节点的 `offset` 处（用户点进去 / 打字后的光标）。
 * jsdom 的 `selectionchange` 走 setTimeout 异步派发，假定时器下要等推进才到，到时选区可能已被
 * blur 清空；这里同步补发一次，和浏览器里「光标变了、切走之前已经记下」的顺序一致。
 */
export function placeCaret(el: HTMLElement, offset: number): void {
  const text = el.firstChild ?? el;
  const range = document.createRange();
  range.setStart(text, offset);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

/** 光标挪到输入框外（切走时别处有了选区）。 */
export function moveCaretOutside(): void {
  const range = document.createRange();
  range.selectNodeContents(document.body);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** 当前光标落在 `el` 里时的位置；不在里面为 null。 */
export function caretIn(el: HTMLElement): { node: Node; offset: number } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!el.contains(range.startContainer)) return null;
  return { node: range.startContainer, offset: range.startOffset };
}

/** 一个打开着的模态弹窗（antd Modal 的结构简化版）。 */
export function openModal(): HTMLDivElement {
  const modal = document.createElement("div");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  document.body.appendChild(modal);
  return modal;
}

/** Monaco 的隐藏输入区。 */
export function makeMonacoInput(): HTMLTextAreaElement {
  const editor = document.createElement("div");
  editor.className = "monaco-editor";
  const input = document.createElement("textarea");
  input.className = "inputarea";
  editor.appendChild(input);
  document.body.appendChild(editor);
  return input;
}
