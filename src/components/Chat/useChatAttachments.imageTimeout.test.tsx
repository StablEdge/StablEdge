// @vitest-environment jsdom
/**
 * 回归：粘贴截图后 Host 迟迟不回（`fs_clipboard_file_paths` 卡住）或编码不结束，占位图片一直没有路径，
 * 发送按钮一直被挡、界面上又没有任何提示。现在最多等 `PASTED_IMAGE_TIMEOUT_MS`，到点撤掉占位并提示重新粘贴；
 * 图片处理结束（含超时）时，「图片还在处理」的发送拦截提示自动撤掉。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { PASTED_IMAGE_TIMEOUT_MS } from "../../features/chat/composer/constants";
import { usePasteNoticeStore } from "../../features/chat/composer/pasteNotice";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/listen", () => ({ listenTauriEvent: vi.fn(async () => vi.fn()) }));
vi.mock("../../platform/localFileDrag", () => ({ registerChatDropTarget: vi.fn(() => vi.fn()) }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));

import { useChatAttachments } from "./useChatAttachments";

type Item = { kind: string; type: string; getAsFile: () => File };

function pasteEvent(items: Item[]) {
  return {
    preventDefault: vi.fn(),
    clipboardData: { getData: () => "", types: ["Files"], items },
  } as unknown as React.ClipboardEvent;
}

const shot = () => new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
const imageItem = (): Item => ({ kind: "file", type: "image/png", getAsFile: shot });

describe("useChatAttachments 粘贴图片超时", () => {
  let host: HTMLDivElement;
  let resolvePaths: (paths: string[]) => void;

  function render() {
    return renderHook(() =>
      useChatAttachments({
        threadId: "thread-1",
        editableRef: { current: host },
        syncFromDom: vi.fn(() => ""),
      }),
    );
  }

  beforeEach(() => {
    host = document.createElement("div");
    URL.createObjectURL = vi.fn(() => "blob:paste");
    URL.revokeObjectURL = vi.fn();
    usePasteNoticeStore.setState({ imageTimeoutByThread: {}, imagePendingByThread: {} });
    invokeCmd.mockReset();
    invokeCmd.mockImplementation((command: string) => {
      if (command === CMD.FS_CLIPBOARD_FILE_PATHS) {
        return new Promise<string[]>((resolve) => (resolvePaths = resolve));
      }
      if (command === CMD.CHAT_ATTACHMENT_SAVE_PASTE) {
        return Promise.resolve({ id: "tf-paste", stored_path: "D:/managed/paste.png" });
      }
      return Promise.reject(new Error(`unexpected command ${command}`));
    });
  });
  afterEach(() => vi.useRealTimers());

  it("Host 一直不回：到点撤掉占位、放开发送并提示重新粘贴", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    usePasteNoticeStore.getState().reportImagePending("thread-1");
    const { result } = render();
    act(() => result.current.handlePaste(pasteEvent([imageItem()])));
    expect(result.current.isCopyingFiles).toBe(true);
    expect(host.querySelectorAll("[data-file-id]")).toHaveLength(1);

    act(() => vi.advanceTimersByTime(PASTED_IMAGE_TIMEOUT_MS - 1));
    expect(result.current.isCopyingFiles).toBe(true);
    expect(usePasteNoticeStore.getState().imageTimeoutByThread["thread-1"]).toBeUndefined();

    act(() => vi.advanceTimersByTime(1));
    expect(result.current.isCopyingFiles).toBe(false);
    expect(result.current.attachedFiles).toEqual([]);
    expect(host.querySelector("[data-file-id]")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:paste");
    const notice = usePasteNoticeStore.getState();
    expect(notice.imageTimeoutByThread["thread-1"]).toBe(true);
    expect(notice.imagePendingByThread["thread-1"]).toBeUndefined();
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_SAVE_PASTE, expect.anything());
  });

  it("期限内处理完：照常落盘，不提示超时，并撤掉「图片还在处理」的拦截提示", async () => {
    usePasteNoticeStore.getState().reportImagePending("thread-1");
    const { result } = render();
    act(() => result.current.handlePaste(pasteEvent([imageItem()])));

    await act(async () => resolvePaths([]));
    await waitFor(() =>
      expect(result.current.attachedFiles[0]).toMatchObject({ path: "D:/managed/paste.png" }),
    );
    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
    const notice = usePasteNoticeStore.getState();
    expect(notice.imageTimeoutByThread["thread-1"]).toBeUndefined();
    expect(notice.imagePendingByThread["thread-1"]).toBeUndefined();
  });
});
