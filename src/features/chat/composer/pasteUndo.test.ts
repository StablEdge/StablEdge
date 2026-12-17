// @vitest-environment jsdom
/**
 * 0070：粘贴自成一步撤销。jsdom 没有原生编辑命令与撤销栈，这里用一个最小的 execCommand
 * 模拟 Blink 的 insertText / insertHTML（在选区处插入、光标放到插入内容之后），
 * 断言粘贴走的是原生命令、且前后都隔开了连续输入。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILE_ATTR, createFileChip } from "../../../components/Chat/chatInput";
import { insertPastedText } from "./pasteText";
import {
  insertTextAsUndoStep,
  pasteChipAtCaret,
  pasteNodesAtCaret,
  sealUndoStep,
} from "./pasteUndo";

type Log = string[];

const fileChip = (id: string, name: string, path = "") =>
  createFileChip({ id, name, path, size: 0 });

function fakeExecCommand(log: Log) {
  return vi.fn((command: string, _ui?: boolean, value?: string) => {
    log.push(`exec:${command}`);
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return false;
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const fragment =
      command === "insertHTML"
        ? range.createContextualFragment(value ?? "")
        : document.createDocumentFragment();
    if (command === "insertText") fragment.append(document.createTextNode(value ?? ""));
    const last = fragment.lastChild;
    range.insertNode(fragment);
    if (last) range.setStartAfter(last);
    // 原生命令自己挪光标，不经过 Selection API（不记成 reselect）。
    sel.collapse(range.startContainer, range.startOffset);
    return true;
  });
}

function caretAtEnd(el: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

let host: HTMLDivElement;
let log: Log;

beforeEach(() => {
  host = document.createElement("div");
  host.contentEditable = "true";
  document.body.append(host);
  log = [];
  document.execCommand = fakeExecCommand(log);
  const sel = window.getSelection()!;
  const remove = sel.removeAllRanges.bind(sel);
  vi.spyOn(sel, "removeAllRanges").mockImplementation(() => {
    log.push("reselect");
    remove();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  host.remove();
});

describe("sealUndoStep / insertTextAsUndoStep", () => {
  it("重设选区但不移动光标", () => {
    host.textContent = "abc";
    caretAtEnd(host);
    log.length = 0;
    sealUndoStep();
    expect(log).toEqual(["reselect"]);
    const range = window.getSelection()!.getRangeAt(0);
    expect(range.collapsed).toBe(true);
    expect(range.startContainer).toBe(host);
    expect(range.startOffset).toBe(1);
  });

  it("纯文本粘贴前后各隔开一次连续输入，粘贴自成一步", () => {
    host.textContent = "刚打的字";
    caretAtEnd(host);
    log.length = 0;
    expect(insertPastedText(host, "粘贴的段落\n第二行")).toBe("native");
    expect(log).toEqual(["reselect", "exec:insertText", "reselect"]);
    expect(host.textContent).toBe("刚打的字粘贴的段落\n第二行");
  });

  it("execCommand 不可用时返回 false", () => {
    (document as { execCommand?: unknown }).execCommand = undefined;
    caretAtEnd(host);
    expect(insertTextAsUndoStep("x")).toBe(false);
  });
});

describe("pasteChipAtCaret", () => {
  it("chip 走一条 insertHTML 命令插入，返回编辑区里实际的节点", () => {
    host.textContent = "看这个";
    caretAtEnd(host);
    log.length = 0;
    const source = fileChip("file-1", "pasted.txt");
    const live = pasteChipAtCaret(host, source);

    expect(log.filter((entry) => entry.startsWith("exec:"))).toEqual(["exec:insertHTML"]);
    expect(live).not.toBe(source);
    expect(live.isConnected).toBe(true);
    expect(live.getAttribute(FILE_ATTR)).toBe("file-1");
    expect(live.hasAttribute("data-paste-mark")).toBe(false);
    expect(host.querySelectorAll(`[${FILE_ATTR}]`)).toHaveLength(1);
    // 插完再隔开一次，粘贴后接着打的字不会并进这一步。
    expect(log[log.length - 1]).toBe("reselect");
  });

  it("撤销后改的属性在重做放回同一节点后仍然有效", () => {
    caretAtEnd(host);
    const live = pasteChipAtCaret(host, fileChip("tmp", "a.png"));
    live.remove(); // 撤销：浏览器移除插入的节点
    live.setAttribute("data-file-path", "D:/managed/a.png"); // 落盘完成
    host.append(live); // 重做：放回同一节点
    expect(host.querySelector(`[${FILE_ATTR}="tmp"]`)?.getAttribute("data-file-path")).toBe(
      "D:/managed/a.png",
    );
  });

  it("execCommand 不可用时退回直接插入 DOM", () => {
    document.execCommand = vi.fn(() => false);
    caretAtEnd(host);
    const source = fileChip("file-2", "b.txt");
    expect(pasteChipAtCaret(host, source)).toBe(source);
    expect(source.parentNode).toBe(host);
  });

  it("编辑区里没有插入位置时不跑命令，追加到末尾", () => {
    window.getSelection()!.removeAllRanges();
    log.length = 0;
    const source = fileChip("file-3", "c.txt");
    pasteChipAtCaret(host, source);
    expect(log.some((entry) => entry.startsWith("exec:"))).toBe(false);
    expect(host.lastChild?.previousSibling).toBe(source);
  });
});

describe("pasteNodesAtCaret", () => {
  it("一组节点合成一条 insertHTML", () => {
    host.textContent = "前";
    caretAtEnd(host);
    log.length = 0;
    const chip = fileChip("file-4", "d.txt", "D:/d.txt");
    pasteNodesAtCaret(host, [document.createTextNode("文字"), chip]);
    expect(log.filter((entry) => entry.startsWith("exec:"))).toEqual(["exec:insertHTML"]);
    expect(host.textContent?.startsWith("前文字")).toBe(true);
    expect(host.querySelector(`[${FILE_ATTR}="file-4"]`)).not.toBeNull();
  });
});
