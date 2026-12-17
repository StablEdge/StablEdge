// @vitest-environment jsdom
/**
 * 回归：截图粘贴先等一次 `fs_clipboard_file_paths` 往返才放 chip，满载时“粘了没反应”。
 * 现在只有位图时占位 chip 在 paste 事件里同步插入，Host 查询并行进行。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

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
const imageItem = (f = shot()): Item => ({ kind: "file", type: "image/png", getAsFile: () => f });

describe("useChatAttachments 截图粘贴不等 Host", () => {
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
    invokeCmd.mockReset();
    invokeCmd.mockImplementation((command: string) => {
      if (command === CMD.FS_CLIPBOARD_FILE_PATHS) {
        return new Promise<string[]>((resolve) => (resolvePaths = resolve));
      }
      if (command === CMD.CHAT_ATTACHMENT_SAVE_PASTE) {
        return Promise.resolve({ id: "tf-paste", stored_path: "D:/managed/paste.png" });
      }
      if (command === CMD.FS_STAT) return Promise.resolve({ size: 3, is_file: true });
      if (command === CMD.CHAT_ATTACHMENT_COPY_LOCAL) {
        return Promise.resolve({ id: "tf-copy", stored_path: "D:/managed/shot.png" });
      }
      return Promise.reject(new Error(`unexpected command ${command}`));
    });
  });

  it("inserts the placeholder chip before fs_clipboard_file_paths resolves", async () => {
    const { result } = render();
    act(() => result.current.handlePaste(pasteEvent([imageItem()])));

    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_CLIPBOARD_FILE_PATHS);
    // Host 还没回：chip 已在输入框里，发送被 pending 挡住。
    const img = host.querySelector("[data-file-id] img") as HTMLImageElement | null;
    expect(img?.getAttribute("src")).toBe("blob:paste");
    expect(img?.decoding).toBe("async");
    expect(result.current.attachedFiles).toHaveLength(1);
    expect(result.current.isCopyingFiles).toBe(true);
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_SAVE_PASTE, expect.anything());

    await act(async () => resolvePaths([]));
    await waitFor(() =>
      expect(result.current.attachedFiles[0]).toMatchObject({ path: "D:/managed/paste.png" }),
    );
    expect(result.current.isCopyingFiles).toBe(false);
  });

  it("drops the placeholder when the host reports a copied file list", async () => {
    const { result } = render();
    act(() => result.current.handlePaste(pasteEvent([imageItem()])));
    expect(result.current.attachedFiles).toHaveLength(1);

    await act(async () => resolvePaths(["D:/work/shot.png"]));
    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_SAVE_PASTE, expect.anything());
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:paste");
    await waitFor(() =>
      expect(result.current.attachedFiles).toEqual([
        expect.objectContaining({ id: "tf-copy", path: "D:/managed/shot.png" }),
      ]),
    );
  });

  it("waits for the host when the clipboard also carries non-image files", async () => {
    const doc = new File(["x"], "notes.docx", { type: "application/msword" });
    const { result } = render();
    act(() =>
      result.current.handlePaste(
        pasteEvent([imageItem(), { kind: "file", type: doc.type, getAsFile: () => doc }]),
      ),
    );
    expect(result.current.attachedFiles).toHaveLength(0);
    expect(host.querySelector("[data-file-id]")).toBeNull();

    await act(async () => resolvePaths([]));
    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
  });
});
