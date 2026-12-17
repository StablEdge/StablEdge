// @vitest-environment jsdom
/**
 * 回归：粘贴约 72KB / 1280 行文本整页卡死。超过阈值的文本不再交给原生 insertText
 * （Blink 逐行插段落），改为存成 txt 附件；存失败时退回单个文本节点。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { markPlainPaste } from "../../features/chat/composer/linkPaste";
import { LARGE_PASTE_LINE_THRESHOLD } from "../../features/chat/composer/constants";
import { usePasteNoticeStore } from "../../features/chat/composer/pasteNotice";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/listen", () => ({ listenTauriEvent: vi.fn(async () => vi.fn()) }));
vi.mock("../../platform/localFileDrag", () => ({ registerChatDropTarget: vi.fn(() => vi.fn()) }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));

import { useChatAttachments } from "./useChatAttachments";

const LARGE_TEXT = Array.from(
  { length: LARGE_PASTE_LINE_THRESHOLD * 4 },
  (_, i) => `pGe @ index-${i}.js:49`,
).join("\n");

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

describe("useChatAttachments 大段文本粘贴", () => {
  let host: HTMLDivElement;
  const execCommand = vi.fn(() => true);
  const syncFromDom = vi.fn(() => "");

  function render() {
    return renderHook(() =>
      useChatAttachments({ threadId: "thread-1", editableRef: { current: host }, syncFromDom }),
    );
  }

  beforeEach(() => {
    host = document.createElement("div");
    host.contentEditable = "true";
    document.body.append(host);
    execCommand.mockClear();
    document.execCommand = execCommand;
    invokeCmd.mockReset();
    syncFromDom.mockClear();
    usePasteNoticeStore.setState({ failedByThread: {} });
  });
  afterEach(() => host.remove());

  it("阈值以下照旧走 insertText", () => {
    const { result } = render();
    act(() => result.current.handlePaste(pasteEvent("hello\nworld")));
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "hello\nworld");
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("Ctrl+V 超过阈值：不调用 execCommand，存成 txt 附件并插入文件 chip", async () => {
    let finish: (v: { id: string; stored_path: string }) => void = () => undefined;
    invokeCmd.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const { result } = render();
    const event = pasteEvent(LARGE_TEXT);

    act(() => result.current.handlePaste(event));

    expect(event.preventDefault).toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.CHAT_ATTACHMENT_SAVE_PASTE,
      expect.objectContaining({ fileName: expect.stringMatching(/\.txt$/), threadId: "thread-1" }),
    );
    // 落盘完成前不允许发送。
    expect(result.current.isCopyingFiles).toBe(true);
    expect(host.querySelectorAll("[data-file-id]")).toHaveLength(1);

    await act(async () => finish({ id: "tf-text", stored_path: "D:/managed/in/pasted.txt" }));

    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
    expect(result.current.attachedFiles[0]).toMatchObject({
      id: "tf-text",
      path: "D:/managed/in/pasted.txt",
    });
    expect(host.querySelector("[data-file-id='tf-text']")).not.toBeNull();
    expect(host.textContent).not.toContain("index-0.js");
  });

  it("落盘完成后同步一次草稿：否则草稿里仍是无路径占位，恢复时附件被删", async () => {
    let finish: (v: { id: string; stored_path: string }) => void = () => undefined;
    invokeCmd.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const { result } = render();
    act(() => result.current.handlePaste(pasteEvent(LARGE_TEXT)));
    syncFromDom.mockClear();

    await act(async () => finish({ id: "tf-sync", stored_path: "D:/managed/in/sync.txt" }));

    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
    expect(host.querySelector("[data-file-id='tf-sync']")?.getAttribute("data-file-path")).toBe(
      "D:/managed/in/sync.txt",
    );
    expect(syncFromDom).toHaveBeenCalled();
  });

  it("Ctrl+Shift+V 超过阈值同样不走 execCommand", () => {
    invokeCmd.mockImplementation(() => new Promise(() => undefined));
    const { result } = render();
    markPlainPaste();
    act(() => result.current.handlePaste(pasteEvent(LARGE_TEXT)));
    expect(execCommand).not.toHaveBeenCalled();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_SAVE_PASTE, expect.anything());
  });

  it("存附件失败：退回为单个文本节点并提示", async () => {
    invokeCmd.mockRejectedValue(new Error("disk full"));
    const { result } = render();

    act(() => result.current.handlePaste(pasteEvent(LARGE_TEXT)));

    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
    expect(execCommand).not.toHaveBeenCalled();
    expect(result.current.attachedFiles).toEqual([]);
    expect(host.querySelector("[data-file-id]")).toBeNull();
    const textNodes = Array.from(host.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE);
    expect(textNodes.some((n) => n.textContent === LARGE_TEXT)).toBe(true);
    expect(syncFromDom).toHaveBeenCalled();
    expect(usePasteNoticeStore.getState().failedByThread["thread-1"]).toBe(true);
  });
});
