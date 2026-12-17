// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { TAURI_EVENT } from "../../platform/events";
import {
  forgetWorkspaceFileCopy,
  rememberWorkspaceFileCopy,
} from "../../features/chat/composer/workspaceFileClipboard";
import { markPlainPaste } from "../../features/chat/composer/linkPaste";

const invokeCmd = vi.fn();
const pickFilePaths = vi.fn();
const pickDirectoryPaths = vi.fn();
type DragEventPayload = { payload?: { paths?: string[]; position?: unknown } };
const listeners = new Map<string, (event: DragEventPayload) => void>();

vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/dialog", () => ({
  pickFilePaths: (...args: unknown[]) => pickFilePaths(...args),
  pickDirectoryPaths: (...args: unknown[]) => pickDirectoryPaths(...args),
}));
vi.mock("../../platform/listen", () => ({
  listenTauriEvent: vi.fn(async (event: string, handler: (payload: DragEventPayload) => void) => {
    listeners.set(event, handler);
    return vi.fn();
  }),
}));
const registerChatDropTarget = vi.fn((..._args: unknown[]) => vi.fn());
vi.mock("../../platform/localFileDrag", () => ({
  registerChatDropTarget: (...args: unknown[]) => registerChatDropTarget(...args),
  // 单栏：原生拖入归属给回最近登记的目标（分屏路由见 useChatDropTarget.test）。
  nativeChatDropTarget: () => registerChatDropTarget.mock.lastCall?.[0],
}));
vi.mock("../../platform/dragPosition", () => ({ clientPointFromTauriPosition: () => null }));
vi.mock("../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-1",
}));

import { useChatAttachments } from "./useChatAttachments";

function setupInvoke() {
  let copyIndex = 0;
  invokeCmd.mockImplementation(async (command: string) => {
    if (command === CMD.FS_STAT) {
      return { size: 42, is_file: true };
    }
    if (command === CMD.CHAT_ATTACHMENT_COPY_LOCAL) {
      copyIndex += 1;
      return {
        id: `tf-${copyIndex}`,
        stored_path: `D:/managed/thread/in/image-${copyIndex}.png`,
        stored_name: `image-${copyIndex}.png`,
        is_image: true,
        thumbnail_data_url: "data:image/png;base64,AA==",
      };
    }
    throw new Error(`unexpected command ${command}`);
  });
}

function renderAttachments(initialActive = true, editable = document.createElement("div")) {
  return renderHook(
    ({ active }: { active: boolean }) =>
      useChatAttachments({
        threadId: "thread-1",
        editableRef: { current: editable },
        syncFromDom: vi.fn(() => ""),
        active,
      }),
    { initialProps: { active: initialActive } },
  );
}

describe("useChatAttachments image staging", () => {
  beforeEach(() => {
    listeners.clear();
    invokeCmd.mockReset();
    pickFilePaths.mockReset();
    pickDirectoryPaths.mockReset();
    registerChatDropTarget.mockClear();
    setupInvoke();
  });

  it("only the active composer registers global drop listeners", async () => {
    const { result, rerender } = renderAttachments(false);
    // 后台标签：不注册应用内 drop 目标，也不监听 Tauri 拖放。
    expect(registerChatDropTarget).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(listeners.has(TAURI_EVENT.DRAG_DROP)).toBe(false);
    // 附件状态机本身仍可用（保住草稿附件）。
    expect(result.current.attachedFiles).toEqual([]);

    rerender({ active: true });
    expect(registerChatDropTarget).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(listeners.has(TAURI_EVENT.DRAG_DROP)).toBe(true));
  });

  it("copies a picked image before exposing it to the composer", async () => {
    pickFilePaths.mockResolvedValue(["D:/external/source.png"]);
    const { result } = renderAttachments();

    await act(async () => result.current.handleFilePick());

    expect(result.current.attachedFiles[0].path).toBe("D:/managed/thread/in/image-1.png");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_COPY_LOCAL, {
      originalPath: "D:/external/source.png",
      originalName: "source.png",
      threadId: "thread-1",
      scopeToken: "scope-1",
    });
  });

  it("copies a Tauri-dropped image through the same immutable path", async () => {
    const { result } = renderAttachments();
    await waitFor(() => expect(listeners.has(TAURI_EVENT.DRAG_DROP)).toBe(true));

    await act(async () => {
      listeners.get(TAURI_EVENT.DRAG_DROP)?.({
        payload: { paths: ["D:/external/dropped.png"] },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(result.current.attachedFiles[0].path).toBe("D:/managed/thread/in/image-1.png");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_COPY_LOCAL, {
      ...{ originalPath: "D:/external/dropped.png", originalName: "dropped.png" },
      ...{ threadId: "thread-1", scopeToken: "scope-1" },
    });
  });

  it("attaches picked folders as directory chips without copying", async () => {
    pickDirectoryPaths.mockResolvedValue(["D:/refs/specs", "D:/refs/notes"]);
    invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.FS_STAT) return { size: 0, is_file: false };
      throw new Error(`unexpected command ${command}`);
    });
    const editable = document.createElement("div");
    const { result } = renderAttachments(true, editable);

    await act(async () => result.current.handleFolderPick());

    expect(
      result.current.attachedFiles.map((file) => [file.name, file.path, file.isDirectory]),
    ).toEqual([
      ["specs", "D:/refs/specs", true],
      ["notes", "D:/refs/notes", true],
    ]);
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_COPY_LOCAL, expect.anything());
    expect(editable.querySelectorAll("[data-file-is-directory='true']")).toHaveLength(2);
    expect(result.current.isCopyingFiles).toBe(false);
  });

  it("does nothing when the folder dialog is cancelled", async () => {
    pickDirectoryPaths.mockResolvedValue(null);
    const { result } = renderAttachments();

    await act(async () => result.current.handleFolderPick());

    expect(result.current.attachedFiles).toEqual([]);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("creates a distinct managed path when the same external path is attached again", async () => {
    pickFilePaths.mockResolvedValue(["D:/external/source.png"]);
    const { result } = renderAttachments();

    await act(async () => result.current.handleFilePick());
    await act(async () => result.current.handleFilePick());

    expect(result.current.attachedFiles.map((file) => file.path)).toEqual([
      "D:/managed/thread/in/image-1.png",
      "D:/managed/thread/in/image-2.png",
    ]);
  });
});

describe("useChatAttachments pasted images", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    URL.createObjectURL = vi.fn(() => "blob:paste");
    URL.revokeObjectURL = vi.fn();
  });

  function pasteImage(handlePaste: (e: React.ClipboardEvent) => void) {
    const file = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    handlePaste({
      preventDefault: vi.fn(),
      clipboardData: {
        getData: () => "",
        items: [{ type: "image/png", getAsFile: () => file }],
      },
    } as unknown as React.ClipboardEvent);
  }

  it("holds sending until the pasted image is base64-encoded and saved", async () => {
    let finishSave: (value: { id: string; stored_path: string }) => void = () => {};
    invokeCmd.mockImplementation(() => new Promise((resolve) => (finishSave = resolve)));
    const { result } = renderAttachments();

    act(() => pasteImage(result.current.handlePaste));

    expect(result.current.attachedFiles[0].path).toBe("");
    expect(result.current.isCopyingFiles).toBe(true);

    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(
        CMD.CHAT_ATTACHMENT_SAVE_PASTE,
        expect.objectContaining({ base64Data: "AQID", fileName: "shot.png" }),
      ),
    );
    expect(result.current.isCopyingFiles).toBe(true);

    await act(async () => finishSave({ id: "tf-paste", stored_path: "D:/managed/paste.png" }));

    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
    expect(result.current.attachedFiles[0]).toMatchObject({
      id: "tf-paste",
      path: "D:/managed/paste.png",
    });
  });

  it("does not route a pasted SVG blob through the image channel", () => {
    const { result } = renderAttachments();
    const svg = new File(["<svg/>"], "logo.svg", { type: "image/svg+xml; charset=utf-8" });
    act(() =>
      result.current.handlePaste({
        preventDefault: vi.fn(),
        clipboardData: {
          getData: () => "",
          items: [{ type: "image/svg+xml; charset=utf-8", getAsFile: () => svg }],
        },
      } as unknown as React.ClipboardEvent),
    );
    expect(result.current.attachedFiles).toEqual([]);
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_SAVE_PASTE, expect.anything());
  });

  it("drops the pasted image instead of leaving an empty one when saving fails", async () => {
    invokeCmd.mockRejectedValue(new Error("disk full"));
    const { result } = renderAttachments();

    act(() => pasteImage(result.current.handlePaste));

    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
    expect(result.current.attachedFiles).toEqual([]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:paste");
  });
});

describe("useChatAttachments pasted explorer files", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    URL.createObjectURL = vi.fn(() => "blob:paste");
    URL.revokeObjectURL = vi.fn();
  });

  function pasteFiles(handlePaste: (e: React.ClipboardEvent) => void, withImage = false) {
    const file = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    const preventDefault = vi.fn();
    handlePaste({
      preventDefault,
      clipboardData: {
        getData: () => "",
        types: ["Files"],
        items: withImage ? [{ type: "image/png", getAsFile: () => file }] : [],
      },
    } as unknown as React.ClipboardEvent);
    return preventDefault;
  }

  it("attaches a copied folder through the host clipboard file list", async () => {
    invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.FS_CLIPBOARD_FILE_PATHS) return ["D:/work/project"];
      if (command === CMD.FS_STAT) return { size: 0, is_file: false };
      throw new Error(`unexpected command ${command}`);
    });
    const { result } = renderAttachments();

    let preventDefault = vi.fn();
    act(() => {
      preventDefault = pasteFiles(result.current.handlePaste);
    });

    expect(preventDefault).toHaveBeenCalled();
    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(result.current.attachedFiles[0]).toMatchObject({
      path: "D:/work/project",
      isDirectory: true,
    });
  });

  it("attaches entries copied in the workspace file tree instead of pasting their paths", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => {} },
      configurable: true,
    });
    await rememberWorkspaceFileCopy(["D:/work/notes.md"]);
    invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.FS_STAT) return { size: 3, is_file: true };
      throw new Error(`unexpected command ${command}`);
    });
    const { result } = renderAttachments();
    const preventDefault = vi.fn();
    act(() => {
      result.current.handlePaste({
        preventDefault,
        clipboardData: {
          getData: (type: string) => (type === "text/plain" ? "D:/work/notes.md" : ""),
          types: ["text/plain"],
          items: [],
        },
      } as unknown as React.ClipboardEvent);
    });

    expect(preventDefault).toHaveBeenCalled();
    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(result.current.attachedFiles[0]).toMatchObject({ path: "D:/work/notes.md" });
    forgetWorkspaceFileCopy();
  });

  it("turns a pasted link into a web page reference chip, unless pasted as plain text", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const insertText = vi.fn(() => true);
    document.execCommand = insertText;
    const { result } = renderAttachments(true, host);
    const paste = () =>
      result.current.handlePaste({
        preventDefault: vi.fn(),
        clipboardData: {
          getData: (type: string) => (type === "text/plain" ? "https://example.com/docs" : ""),
          types: ["text/plain"],
          items: [],
        },
      } as unknown as React.ClipboardEvent);
    act(() => paste());
    expect(host.querySelector("[data-context-ref-id]")?.textContent).toContain("example.com/docs");

    const before = host.querySelectorAll("[data-context-ref-id]").length;
    markPlainPaste();
    act(() => paste());
    expect(host.querySelectorAll("[data-context-ref-id]")).toHaveLength(before);
    expect(insertText).toHaveBeenCalledWith("insertText", false, "https://example.com/docs");
    host.remove();
  });

  it("falls back to image paste when the clipboard has no file paths", async () => {
    invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.FS_CLIPBOARD_FILE_PATHS) return [];
      if (command === CMD.CHAT_ATTACHMENT_SAVE_PASTE) {
        return { id: "tf-paste", stored_path: "D:/managed/paste.png" };
      }
      throw new Error(`unexpected command ${command}`);
    });
    const { result } = renderAttachments();

    act(() => {
      pasteFiles(result.current.handlePaste, true);
    });

    await waitFor(() =>
      expect(result.current.attachedFiles[0]).toMatchObject({ path: "D:/managed/paste.png" }),
    );
  });
});
