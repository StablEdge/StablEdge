// @vitest-environment jsdom
/**
 * 0070：大段文本粘贴转成的 txt 附件进撤销栈。用最小的 insertHTML 模拟原生命令；
 * 撤销 / 重做按浏览器的做法移除 / 放回同一个节点。
 * Q-286-11：资源管理器复制的文件异步粘贴，替换粘贴时的选区也得是一步可撤销的命令。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LARGE_PASTE_LINE_THRESHOLD } from "../../features/chat/composer/constants";
import { liveAttachedFiles } from "../../features/chat/composer/composerPayload";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/listen", () => ({ listenTauriEvent: vi.fn(async () => vi.fn()) }));
vi.mock("../../platform/localFileDrag", () => ({ registerChatDropTarget: vi.fn(() => vi.fn()) }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));
const stageExternalAttachment = vi.fn();
vi.mock("../../features/chat/composer/stageExternalAttachment", () => ({
  stageExternalAttachment: (...args: unknown[]) => stageExternalAttachment(...args),
}));

import { CMD } from "../../platform/commands";
import { useChatAttachments } from "./useChatAttachments";

const LARGE_TEXT = Array.from({ length: LARGE_PASTE_LINE_THRESHOLD + 5 }, (_, i) => `l${i}`).join(
  "\n",
);

function pasteEvent(text: string) {
  return {
    preventDefault: vi.fn(),
    clipboardData: {
      getData: (type: string) => (type === "text/plain" ? text : ""),
      types: ["text/plain"],
      items: [],
    },
  } as unknown as React.ClipboardEvent;
}

function filePasteEvent() {
  return {
    preventDefault: vi.fn(),
    clipboardData: {
      getData: () => "",
      types: ["Files"],
      items: [{ kind: "file", type: "text/plain", getAsFile: () => null }],
    },
  } as unknown as React.ClipboardEvent;
}

/** 每次命令前的编辑区快照，当作浏览器的撤销栈；另记下命令替换的是哪段文字。 */
const undoStack: { html: string; replaced: string }[] = [];

const execCommand = vi.fn((command: string, _ui?: boolean, value?: string) => {
  const sel = window.getSelection();
  if (command !== "insertHTML" || !sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const editable = (node instanceof Element ? node : node.parentElement)?.closest(
    "[contenteditable]",
  );
  undoStack.push({ html: editable?.innerHTML ?? "", replaced: range.toString() });
  range.deleteContents();
  const fragment = range.createContextualFragment(value ?? "");
  const last = fragment.lastChild;
  range.insertNode(fragment);
  if (last) range.setStartAfter(last);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
});

describe("useChatAttachments 粘贴转附件可撤销（0070）", () => {
  let host: HTMLDivElement;
  const syncFromDom = vi.fn(() => "");

  beforeEach(() => {
    host = document.createElement("div");
    // jsdom 没实现 contentEditable 属性（赋值只是挂个普通字段、不落 attribute），模拟的 insertHTML
    // 按 `[contenteditable]` 找编辑区记快照，必须写成 attribute，否则快照恒为空串。
    host.setAttribute("contenteditable", "true");
    host.textContent = "请总结：";
    document.body.append(host);
    const range = document.createRange();
    range.selectNodeContents(host);
    range.collapse(false);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    execCommand.mockClear();
    undoStack.length = 0;
    document.execCommand = execCommand;
    invokeCmd.mockReset();
    stageExternalAttachment.mockReset();
  });
  afterEach(() => host.remove());

  it("占位 chip 走 insertHTML 进撤销栈；撤销后附件不再计入，重做放回的 chip 带着落盘结果", async () => {
    let finish: (v: { id: string; stored_path: string }) => void = () => undefined;
    invokeCmd.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const { result } = renderHook(() =>
      useChatAttachments({ threadId: "thread-1", editableRef: { current: host }, syncFromDom }),
    );

    act(() => result.current.handlePaste(pasteEvent(LARGE_TEXT)));

    expect(execCommand).toHaveBeenCalledWith("insertHTML", false, expect.any(String));
    expect(execCommand).not.toHaveBeenCalledWith(
      "insertText",
      expect.anything(),
      expect.anything(),
    );
    const chip = host.querySelector("[data-file-id]")!;
    expect(chip).not.toBeNull();
    expect(host.textContent?.startsWith("请总结：")).toBe(true);

    // Ctrl+Z：浏览器撤掉 insertHTML，chip 离开编辑区，粘贴前的文字原样保留。
    chip.remove();
    expect(host.textContent).toBe("请总结： ");
    await act(async () => finish({ id: "tf-1", stored_path: "D:/managed/pasted.txt" }));
    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
    expect(liveAttachedFiles(host, result.current.attachedFiles)).toEqual([]);

    // Ctrl+Y：放回同一个节点，落盘结果已写在上面，附件重新计入。
    host.insertBefore(chip, host.lastChild);
    expect(chip.getAttribute("data-file-id")).toBe("tf-1");
    expect(chip.getAttribute("data-file-path")).toBe("D:/managed/pasted.txt");
    expect(liveAttachedFiles(host, result.current.attachedFiles)).toHaveLength(1);
  });

  it("存附件失败时 chip 已被撤掉，不再把文字塞回输入框", async () => {
    let fail: (e: Error) => void = () => undefined;
    invokeCmd.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)));
    const { result } = renderHook(() =>
      useChatAttachments({ threadId: "thread-1", editableRef: { current: host }, syncFromDom }),
    );
    act(() => result.current.handlePaste(pasteEvent(LARGE_TEXT)));
    host.querySelector("[data-file-id]")!.remove();

    await act(async () => fail(new Error("disk full")));
    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
    expect(host.textContent).not.toContain("l0");
  });

  it("全选后粘贴文件：一步替换原选区，撤销可恢复原文（Q-286-11）", async () => {
    const original = "这是一段写了很久的原文。".repeat(8);
    host.textContent = original;
    const all = document.createRange();
    all.selectNodeContents(host);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(all);
    let givePaths: (paths: string[]) => void = () => undefined;
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.FS_CLIPBOARD_FILE_PATHS
        ? new Promise((resolve) => (givePaths = resolve))
        : Promise.resolve(null),
    );
    stageExternalAttachment.mockImplementation(async (path: string) => ({
      id: `f-${path}`,
      name: path.split("/").pop(),
      size: 1,
      path,
    }));
    const { result } = renderHook(() =>
      useChatAttachments({ threadId: "thread-1", editableRef: { current: host }, syncFromDom }),
    );

    act(() => result.current.handlePaste(filePasteEvent()));
    // 等 Host 期间焦点 / 选区变了：仍替换粘贴时的选区，原文也还没被动。
    window.getSelection()!.removeAllRanges();
    expect(host.textContent).toBe(original);
    await act(async () => givePaths(["C:/docs/a.pdf", "C:/docs/b.pdf"]));
    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));

    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(undoStack).toHaveLength(1);
    expect(undoStack[0].replaced).toBe(original);
    expect(host.querySelectorAll("[data-file-id]")).toHaveLength(2);
    expect(host.textContent).not.toContain(original);
    expect(liveAttachedFiles(host, result.current.attachedFiles)).toHaveLength(2);

    // Ctrl+Z：浏览器回到这一步之前——原文回来，两个附件都不再计入。
    host.innerHTML = undoStack[0].html;
    expect(host.textContent).toBe(original);
    expect(liveAttachedFiles(host, result.current.attachedFiles)).toEqual([]);
  });
});
