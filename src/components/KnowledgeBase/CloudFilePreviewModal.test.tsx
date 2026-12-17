import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageObject } from "../../api/storageApi";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
const storage = vi.hoisted(() => ({ getContent: vi.fn() }));
const progress = vi.hoisted(() => ({
  emit: null as null | ((payload: unknown) => void),
}));
const translate = vi.hoisted(() => (key: string) => key);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
  }),
}));
vi.mock("../../api/storageApi", () => ({ getStorageObjectContent: storage.getContent }));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
// 只替换宿主事件订阅；其余导出（如 AuthManager 加载时要的 listenUiEvent）用真实实现。
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: (_event: string, handler: (event: { payload: unknown }) => void) => {
    progress.emit = (payload) => handler({ payload });
    return Promise.resolve(() => {
      progress.emit = null;
    });
  },
}));
// 图片 / 文本走编辑器渲染；这里只关心交给它的 dataUrl。
vi.mock("../editor/EditorBody", () => ({
  EditorBody: ({ tab }: { tab: { dataUrl: string | null } }) => (
    <img data-testid="editor-image" alt="" src={tab.dataUrl ?? undefined} />
  ),
}));

import { CloudFilePreviewModal } from "./CloudFilePreviewModal";

const MIB = 1024 * 1024;
/** 宿主签发的预览地址（测试里用任意地址，前端只原样交给元素）。 */
const PREVIEW_URL = "http://preview.test/00112233445566778899aabbccddeeff/plan.pdf";

const READ_ONLY_CAPABILITIES = {
  can_view: true,
  can_upload: false,
  can_create_folder: false,
  can_update: false,
  can_delete: false,
  can_set_visibility: false,
  read_only: true,
};

function storageFile(name: string, overrides: Partial<StorageObject> = {}): StorageObject {
  return {
    uuid: "file-1",
    name,
    object_kind: "file",
    parent_uuid: null,
    is_dir: false,
    size_bytes: 1024,
    mime_type: null,
    visibility: "private",
    capabilities: READ_ONLY_CAPABILITIES,
    ...overrides,
  };
}

function renderModal(file: StorageObject) {
  return render(<CloudFilePreviewModal file={file} onClose={() => {}} />);
}

function previewCalls() {
  return invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.CLOUD_OPEN_CACHED);
}

describe("CloudFilePreviewModal", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    storage.getContent.mockReset();
    progress.emit = null;
  });

  it("previews a pdf through the host-issued previewUrl", async () => {
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.CLOUD_OPEN_CACHED
        ? Promise.resolve({ path: "C:/cache/plan.pdf", reused: false, previewUrl: PREVIEW_URL })
        : Promise.resolve(true),
    );
    const { unmount } = renderModal(storageFile("plan.pdf", { mime_type: "application/pdf" }));
    await waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
    expect(document.querySelector("iframe")?.getAttribute("src")).toBe(PREVIEW_URL);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CLOUD_OPEN_CACHED, {
      objectUuid: "file-1",
      requestId: expect.any(String),
      action: "preview",
    });
    // 不再经 IPC 取正文拼 Blob。
    expect(storage.getContent).not.toHaveBeenCalled();
    // 已经下完：关弹窗不用再取消。
    unmount();
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.CLOUD_OPEN_CANCEL, expect.anything());
  });

  it("shows download progress and cancels the unfinished download on unmount", async () => {
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.CLOUD_OPEN_CACHED ? new Promise(() => {}) : Promise.resolve(true),
    );
    const { unmount } = renderModal(storageFile("clip.mp4", { mime_type: "video/mp4" }));
    await waitFor(() => expect(previewCalls()).toHaveLength(1));
    const [, args] = previewCalls()[0] as [string, { requestId: string; action: string }];
    expect(args.action).toBe("preview");
    act(() => {
      progress.emit?.({ requestId: "someone-else", receivedBytes: 1, totalBytes: 2 });
    });
    expect(screen.getByText("cloud.preview.loading")).toBeInTheDocument();
    act(() => {
      progress.emit?.({ requestId: args.requestId, receivedBytes: 40, totalBytes: 100 });
    });
    expect(screen.getByText("cloud.preview.loadingProgress")).toBeInTheDocument();
    unmount();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.CLOUD_OPEN_CANCEL, { requestId: args.requestId });
  });

  it("types image blobs by extension even when the server says octet-stream", async () => {
    storage.getContent.mockResolvedValue(
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "application/octet-stream" }),
    );
    renderModal(storageFile("logo.png", { mime_type: "application/octet-stream" }));
    await waitFor(() =>
      expect(screen.getByTestId("editor-image").getAttribute("src")).toMatch(/^data:image\/png/),
    );
    expect(storage.getContent).toHaveBeenCalledWith("file-1");
    expect(previewCalls()).toHaveLength(0);
  });

  it("shows the too-large notice above the host limit of 200 MiB", () => {
    renderModal(storageFile("movie.mp4", { mime_type: "video/mp4", size_bytes: 200 * MIB + 1 }));
    expect(screen.getByText("cloud.preview.tooLarge")).toBeInTheDocument();
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("no longer applies the 50 MiB blob limit to media", async () => {
    invokeCmd.mockImplementation(() => new Promise(() => {}));
    renderModal(storageFile("movie.mp4", { mime_type: "video/mp4", size_bytes: 120 * MIB }));
    expect(screen.queryByText("cloud.preview.tooLarge")).toBeNull();
    await waitFor(() => expect(previewCalls()).toHaveLength(1));
  });
});
