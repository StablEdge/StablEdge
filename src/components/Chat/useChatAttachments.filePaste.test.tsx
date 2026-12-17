// @vitest-environment jsdom
/**
 * 0010 复核：资源管理器里复制的文件 Ctrl+V / 右键「粘贴」进输入框，按 Host 读到的剪贴板文件列表
 * 落成附件（与拖入同一流程）。补齐原测试只覆盖「单个文件夹」时漏掉的：普通文件、多选混合、
 * 文件在复制后被删、Host 读剪贴板失败，以及右键粘贴从读剪贴板到落附件的整条链路。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { readClipboardAsPasteEvent } from "../../features/chat/composer/menuPaste";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../platform/listen", () => ({ listenTauriEvent: vi.fn(async () => vi.fn()) }));
vi.mock("../../platform/localFileDrag", () => ({ registerChatDropTarget: vi.fn(() => vi.fn()) }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));

import { useChatAttachments } from "./useChatAttachments";

type Item = { kind: string; type: string; getAsFile: () => File };

/** 磁盘上的假文件：路径 → FS_STAT 结果；不在表里的路径 stat 失败（复制后被删）。 */
const DISK: Record<string, { size: number; is_file: boolean }> = {
  "C:\\Users\\me\\Documents\\notes.md": { size: 12, is_file: true },
  "C:\\Users\\me\\Pictures\\shot.png": { size: 3, is_file: true },
  "D:\\work\\project": { size: 0, is_file: false },
};

function setupHost(clipboardPaths: () => Promise<string[]>) {
  let copyIndex = 0;
  invokeCmd.mockImplementation(async (command: string, args?: { path?: string }) => {
    if (command === CMD.FS_CLIPBOARD_FILE_PATHS) return clipboardPaths();
    if (command === CMD.FS_STAT) {
      const meta = args?.path ? DISK[args.path] : undefined;
      if (!meta) throw new Error("not found");
      return meta;
    }
    if (command === CMD.CHAT_ATTACHMENT_COPY_LOCAL) {
      copyIndex += 1;
      return {
        id: `tf-${copyIndex}`,
        stored_path: `D:/managed/thread-1/in/image-${copyIndex}.png`,
        stored_name: `image-${copyIndex}.png`,
        is_image: true,
        thumbnail_data_url: "",
      };
    }
    if (command === CMD.CHAT_ATTACHMENT_SAVE_PASTE) {
      return { id: "tf-paste", stored_path: "D:/managed/paste.png" };
    }
    throw new Error(`unexpected command ${command}`);
  });
}

function ctrlVFiles(items: Item[] = []) {
  return {
    preventDefault: vi.fn(),
    clipboardData: { getData: () => "", types: ["Files"], items },
  } as unknown as React.ClipboardEvent;
}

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

beforeEach(() => {
  host = document.createElement("div");
  URL.createObjectURL = vi.fn(() => "blob:paste");
  URL.revokeObjectURL = vi.fn();
  invokeCmd.mockReset();
});

describe("Ctrl+V 粘贴资源管理器复制的文件", () => {
  it("普通文件（如 .md）按原路径落成文件 chip，不当文本、不另存", async () => {
    setupHost(async () => ["C:\\Users\\me\\Documents\\notes.md"]);
    const { result } = render();
    const event = ctrlVFiles();

    act(() => result.current.handlePaste(event));

    expect(event.preventDefault).toHaveBeenCalled();
    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(result.current.attachedFiles[0]).toMatchObject({
      name: "notes.md",
      path: "C:\\Users\\me\\Documents\\notes.md",
      isDirectory: false,
    });
    expect(host.querySelectorAll("[data-file-id]")).toHaveLength(1);
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_SAVE_PASTE, expect.anything());
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_COPY_LOCAL, expect.anything());
    expect(result.current.isCopyingFiles).toBe(false);
  });

  it("多选混合：文件、图片、文件夹按复制顺序全部落成附件，图片复制进托管目录", async () => {
    setupHost(async () => [
      "C:\\Users\\me\\Documents\\notes.md",
      "C:\\Users\\me\\Pictures\\shot.png",
      "D:\\work\\project",
    ]);
    const { result } = render();

    act(() => result.current.handlePaste(ctrlVFiles()));

    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(3));
    expect(
      result.current.attachedFiles.map((file) => [file.name, file.path, file.isDirectory]),
    ).toEqual([
      ["notes.md", "C:\\Users\\me\\Documents\\notes.md", false],
      ["shot.png", "D:/managed/thread-1/in/image-1.png", false],
      ["project", "D:\\work\\project", true],
    ]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_COPY_LOCAL, {
      originalPath: "C:\\Users\\me\\Pictures\\shot.png",
      originalName: "shot.png",
      threadId: "thread-1",
      scopeToken: "scope-1",
    });
    expect(host.querySelectorAll("[data-file-id]")).toHaveLength(3);
  });

  it("复制后被删掉的文件跳过，其余照常落成附件", async () => {
    setupHost(async () => ["C:\\gone\\deleted.md", "C:\\Users\\me\\Documents\\notes.md"]);
    const { result } = render();

    act(() => result.current.handlePaste(ctrlVFiles()));

    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(result.current.attachedFiles[0].name).toBe("notes.md");
    await waitFor(() => expect(result.current.isCopyingFiles).toBe(false));
  });

  it("Host 读剪贴板失败：不抛错、不留占位；只有截图时退回图片粘贴", async () => {
    setupHost(() => Promise.reject(new Error("clipboard busy")));
    const { result } = render();

    act(() => result.current.handlePaste(ctrlVFiles()));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.attachedFiles).toEqual([]);
    expect(result.current.isCopyingFiles).toBe(false);

    const shot = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    act(() =>
      result.current.handlePaste(
        ctrlVFiles([{ kind: "file", type: "image/png", getAsFile: () => shot }]),
      ),
    );
    await waitFor(() =>
      expect(result.current.attachedFiles[0]).toMatchObject({ path: "D:/managed/paste.png" }),
    );
  });
});

/** jsdom 没有 DataTransfer；按 Chromium 行为补一个最小实现：加了文件就多出 `Files` 类型。 */
class FakeDataTransfer {
  private readonly data = new Map<string, string>();
  private readonly files: File[] = [];
  readonly items = {
    add: (file: File) => {
      this.files.push(file);
    },
    [Symbol.iterator]: () =>
      this.files
        .map((file) => ({ kind: "file", type: file.type, getAsFile: () => file }))
        [Symbol.iterator](),
  };
  get types(): string[] {
    return [...this.data.keys(), ...(this.files.length > 0 ? ["Files"] : [])];
  }
  setData(type: string, value: string) {
    this.data.set(type, value);
  }
  getData(type: string) {
    return this.data.get(type) ?? "";
  }
}

describe("右键「粘贴」资源管理器复制的文件（与 Ctrl+V 同一处理）", () => {
  beforeEach(() => {
    vi.stubGlobal("DataTransfer", FakeDataTransfer);
    // 资源管理器复制文件时剪贴板里还有一份路径文本：不能把它当文字粘进去。
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: vi.fn(async () => "C:\\Users\\me\\Documents\\notes.md"),
        read: vi.fn(async () => []),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("读到 Host 文件列表后落成附件，占位文件不会被当成图片 / 文件另存", async () => {
    setupHost(async () => ["C:\\Users\\me\\Documents\\notes.md"]);
    const execCommand = vi.fn(() => true);
    document.execCommand = execCommand;
    const { result } = render();

    const event = await readClipboardAsPasteEvent();
    act(() => result.current.handlePaste(event));

    await waitFor(() => expect(result.current.attachedFiles).toHaveLength(1));
    expect(result.current.attachedFiles[0]).toMatchObject({
      name: "notes.md",
      path: "C:\\Users\\me\\Documents\\notes.md",
    });
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.CHAT_ATTACHMENT_SAVE_PASTE, expect.anything());
    expect(execCommand).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("C:\\Users\\me\\Documents\\notes.md");
  });
});
