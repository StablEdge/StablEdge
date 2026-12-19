// @vitest-environment jsdom
/**
 * 0010：微信、Outlook 等复制的虚拟文件（没有 CF_HDROP 路径）粘贴进输入框。
 * Host 读出内容存进对话附件目录后落成文件 chip；读不出来时提示用户改用拖入，不静默丢弃。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { usePasteNoticeStore } from "../../features/chat/composer/pasteNotice";

const invokeCmd = vi.fn();
const invokeCommand = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  invokeCommand: (...args: unknown[]) => invokeCommand(...args),
}));
vi.mock("../../platform/listen", () => ({ listenTauriEvent: vi.fn(async () => vi.fn()) }));
vi.mock("../../platform/localFileDrag", () => ({ registerChatDropTarget: vi.fn(() => vi.fn()) }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));

import { useChatAttachments } from "./useChatAttachments";

const STORED = {
  id: "tf-virtual-1",
  name: "合同.pdf",
  size: 4096,
  stored_path: "D:/managed/thread-1/in/tf-virtual-1.pdf",
  is_image: false,
  thumbnail_data_url: "",
};

let host: HTMLDivElement;

function render() {
  return renderHook(() =>
    useChatAttachments({
      threadId: "thread-1",
      editableRef: { current: host },
      syncFromDom: vi.fn(() => ""),
    }),
  );
}

function paste(types: string[], data: Record<string, string> = {}) {
  return {
    preventDefault: vi.fn(),
    clipboardData: { getData: (mime: string) => data[mime] ?? "", types, items: [] },
  } as unknown as React.ClipboardEvent;
}

function noticeShown(): boolean {
  return Boolean(usePasteNoticeStore.getState().virtualFileByThread["thread-1"]);
}

beforeEach(() => {
  host = document.createElement("div");
  invokeCmd.mockReset();
  invokeCommand.mockReset();
  usePasteNoticeStore.setState({ failedByThread: {}, virtualFileByThread: {} });
  // 没有 CF_HDROP 路径：资源管理器以外的应用复制的文件都是这样。
  invokeCmd.mockImplementation(async (command: string) => {
    if (command === CMD.FS_CLIPBOARD_FILE_PATHS) return [];
    throw new Error(`unexpected command ${command}`);
  });
});

describe("粘贴虚拟文件", () => {
  it("Host 读出的虚拟文件落成附件和文件 chip", async () => {
    invokeCommand.mockResolvedValue({ found: true, files: [STORED], skipped: [] });
    const { result } = render();

    act(() => result.current.handlePaste(paste(["Files"])));

    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(result.current.attachedFiles[0]).toMatchObject({
      id: "tf-virtual-1",
      name: "合同.pdf",
      path: "D:/managed/thread-1/in/tf-virtual-1.pdf",
      isDirectory: false,
    });
    expect(invokeCommand).toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_PASTE_VIRTUAL_FILES, {
      threadId: "thread-1",
      scopeToken: "scope-1",
    });
    expect(host.querySelectorAll("[data-file-id]")).toHaveLength(1);
    expect(noticeShown()).toBe(false);
  });

  it("WebView 不报 Files、粘贴内容为空文本时也问 Host（Outlook 附件 / 右键粘贴）", async () => {
    invokeCommand.mockResolvedValue({ found: true, files: [STORED], skipped: [] });
    const { result } = render();

    act(() => result.current.handlePaste(paste([])));

    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FS_CLIPBOARD_FILE_PATHS);
  });

  it("有文件超限被跳过：存好的照常落附件，同时提示改用拖入", async () => {
    invokeCommand.mockResolvedValue({ found: true, files: [STORED], skipped: ["too_large"] });
    const { result } = render();

    act(() => result.current.handlePaste(paste(["Files"])));

    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    await waitFor(() => expect(noticeShown()).toBe(true));
  });

  it("找到虚拟文件但一个都没存成时提示", async () => {
    invokeCommand.mockResolvedValue({ found: true, files: [], skipped: ["unreadable"] });
    const { result } = render();

    act(() => result.current.handlePaste(paste(["Files"])));

    await waitFor(() => expect(noticeShown()).toBe(true));
    expect(result.current.attachedFiles).toEqual([]);
  });

  it("Host 调用失败且 WebView 看到了文件：提示，不静默丢弃", async () => {
    invokeCommand.mockRejectedValue(new Error("clipboard busy"));
    const { result } = render();

    act(() => result.current.handlePaste(paste(["Files"])));

    await waitFor(() => expect(noticeShown()).toBe(true));
    expect(result.current.attachedFiles).toEqual([]);
  });

  it("空文本粘贴、剪贴板里也没有虚拟文件：什么都不做、不提示", async () => {
    invokeCommand.mockResolvedValue({ found: false, files: [], skipped: [] });
    const { result } = render();

    act(() => result.current.handlePaste(paste([])));

    await waitFor(() => expect(invokeCommand).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.attachedFiles).toEqual([]);
    expect(noticeShown()).toBe(false);
  });

  it("剪贴板有 CF_HDROP 路径时不问虚拟文件", async () => {
    invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.FS_CLIPBOARD_FILE_PATHS) return ["C:\\Users\\me\\notes.md"];
      if (command === CMD.FS_STAT) return { size: 3, is_file: true };
      throw new Error(`unexpected command ${command}`);
    });
    const { result } = render();

    act(() => result.current.handlePaste(paste(["Files"])));

    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(invokeCommand).not.toHaveBeenCalled();
  });

  it("只报读不出值的 text/uri-list（WebKitGTK 粘贴文件管理器复制的文件）：按文件问 Host 要路径", async () => {
    invokeCmd.mockImplementation(async (command: string) => {
      // 用非图片：图片会走 copyLocalAttachment 另一条命令，与这里要验的「问 Host 要路径」无关。
      if (command === CMD.FS_CLIPBOARD_FILE_PATHS) return ["/home/me/Documents/notes.md"];
      if (command === CMD.FS_STAT) return { size: 3, is_file: true };
      throw new Error(`unexpected command ${command}`);
    });
    const { result } = render();

    act(() => result.current.handlePaste(paste(["text/uri-list"])));

    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_CLIPBOARD_FILE_PATHS);
    expect(invokeCommand).not.toHaveBeenCalled();
  });

  it("浏览器复制的链接（uri-list 和纯文本都有值）照常按文本粘贴，不问 Host", () => {
    const url = "https://example.com/a";
    const { result } = render();

    act(() =>
      result.current.handlePaste(
        paste(["text/uri-list", "text/plain"], { "text/uri-list": url, "text/plain": url }),
      ),
    );

    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FS_CLIPBOARD_FILE_PATHS);
    expect(invokeCommand).not.toHaveBeenCalled();
  });
});
