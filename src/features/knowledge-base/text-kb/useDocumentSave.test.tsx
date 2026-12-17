import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  markdown: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
}));

vi.mock("../../../api/storageDocumentContent", () => ({
  getStorageObjectDetail: api.detail,
  getDocumentMarkdown: api.markdown,
}));
vi.mock("../../../api/storageDocumentsApi", () => ({
  updateDocumentContent: api.update,
  createStorageDocument: api.create,
}));

import { StorageApiError } from "../../../api/storageErrors";
import type { StorageObject } from "../../../api/storageApi";
import { useDocumentSave, type DocumentSaveOptions } from "./useDocumentSave";

const BASE_TIME = "2026-01-01T00:00:00Z";
const NEXT_TIME = "2026-01-01T00:05:00Z";
const THEIR_TIME = "2026-01-01T00:10:00Z";
const HTTP_CONFLICT = 409;
const VERSION_CONFLICT_CODE = 5502;
const NAME_CONFLICT_CODE = 409;
const OTHER_CONFLICT_CODE = 4090;

const object = (uuid: string, name: string) => ({ uuid, name }) as unknown as StorageObject;
const versionConflict = () =>
  new StorageApiError(
    VERSION_CONFLICT_CODE,
    HTTP_CONFLICT,
    "stale",
    undefined,
    "STORAGE_VERSION_CONFLICT",
  );

function setup(overrides: Partial<DocumentSaveOptions> = {}) {
  const options: DocumentSaveOptions = {
    kb: object("kb-1", "库"),
    doc: object("doc-1", "文档"),
    initialMarkdown: "原文\n",
    initialContentUpdatedAt: BASE_TIME,
    onSaved: vi.fn(),
    onReplaced: vi.fn(),
    onSavedAs: vi.fn(),
    onError: vi.fn(),
    saveAsName: (name, n) => `${name}（${n}）`,
    ...overrides,
  };
  return { options, hook: renderHook(() => useDocumentSave(options)) };
}

async function edit(hook: ReturnType<typeof setup>["hook"], markdown: string) {
  act(() => hook.result.current.schedule(markdown));
  await act(() => hook.result.current.flush());
}

/** 后端判定对方已改正文：第一次写入 409 + 5502，对方版本为 THEIR_TIME。 */
function remoteChanged(markdown: string) {
  api.update.mockRejectedValueOnce(versionConflict());
  api.detail.mockResolvedValue({ content_updated_at: THEIR_TIME });
  api.markdown.mockResolvedValue(markdown);
}

describe("useDocumentSave", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.update.mockResolvedValue({ content_updated_at: NEXT_TIME });
  });

  it("内容没变时不发请求", async () => {
    const { hook } = setup();
    await edit(hook, "原文\n");
    expect(api.update).not.toHaveBeenCalled();
    expect(hook.result.current.status).toBe("saved");
  });

  it("写入时带上次读到的 content_updated_at，并以响应里的新值作为下次前提", async () => {
    const { hook, options } = setup();
    await edit(hook, "改 1\n");
    expect(api.update).toHaveBeenCalledWith("doc-1", "改 1\n", BASE_TIME);
    expect(options.onSaved).toHaveBeenCalledWith("改 1\n");
    await edit(hook, "改 2\n");
    expect(api.update).toHaveBeenLastCalledWith("doc-1", "改 2\n", NEXT_TIME);
    // 正常保存不再先读远端比对
    expect(api.detail).not.toHaveBeenCalled();
    expect(api.markdown).not.toHaveBeenCalled();
  });

  it("响应缺 content_updated_at 时下次不带前提，不沿用旧值", async () => {
    api.update.mockResolvedValueOnce({ content_updated_at: null });
    const { hook } = setup();
    await edit(hook, "改 1\n");
    await edit(hook, "改 2\n");
    expect(api.update).toHaveBeenLastCalledWith("doc-1", "改 2\n", null);
  });

  it("5502 后先取元数据再取正文；对方正文与我上次保存的一致时用新前提重写", async () => {
    remoteChanged("原文\n");
    const { hook } = setup();
    await edit(hook, "我的修改\n");
    expect(api.detail.mock.invocationCallOrder[0]).toBeLessThan(
      api.markdown.mock.invocationCallOrder[0],
    );
    expect(api.update).toHaveBeenLastCalledWith("doc-1", "我的修改\n", THEIR_TIME);
    expect(hook.result.current.conflict).toBeNull();
    expect(hook.result.current.status).toBe("saved");
  });

  it("他人改了正文时进入冲突；覆盖时以对方版本为前提保存我的版本", async () => {
    remoteChanged("他人的版本\n");
    const { hook } = setup();
    await edit(hook, "我的修改\n");
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBe("conflict");
    expect(hook.result.current.conflict).toEqual({
      remoteMarkdown: "他人的版本\n",
      remoteContentUpdatedAt: THEIR_TIME,
    });
    expect(hook.result.current.currentDraft()).toBe("我的修改\n");
    await act(() => hook.result.current.overwrite(hook.result.current.currentDraft()));
    expect(api.update).toHaveBeenLastCalledWith("doc-1", "我的修改\n", THEIR_TIME);
    expect(hook.result.current.conflict).toBeNull();
  });

  it("其他 409（非 5502）不进入冲突界面，按失败处理", async () => {
    api.update.mockRejectedValueOnce(new StorageApiError(OTHER_CONFLICT_CODE, HTTP_CONFLICT, "x"));
    const { hook, options } = setup();
    await edit(hook, "改 1\n");
    expect(api.detail).not.toHaveBeenCalled();
    expect(hook.result.current.status).toBe("error");
    expect(options.onError).toHaveBeenCalled();
  });

  it("flush 直接返回保存结果，不用等重渲染（「完成」据此决定是否退出编辑）", async () => {
    const { hook } = setup();
    act(() => hook.result.current.schedule("改 1\n"));
    await expect(act(() => hook.result.current.flush())).resolves.toBe("saved");

    remoteChanged("他人的版本\n");
    act(() => hook.result.current.schedule("改 2\n"));
    await expect(act(() => hook.result.current.flush())).resolves.toBe("conflict");
  });

  it("保存失败时 flush 返回 error", async () => {
    api.update.mockRejectedValueOnce(new Error("offline"));
    const { hook, options } = setup();
    act(() => hook.result.current.schedule("改 1\n"));
    await expect(act(() => hook.result.current.flush())).resolves.toBe("error");
    expect(options.onError).toHaveBeenCalled();
  });

  it("放弃我的修改：用对方版本替换，并以对方版本作为之后的前提", async () => {
    remoteChanged("他人的版本\n");
    const { hook, options } = setup();
    await edit(hook, "我的修改\n");
    act(() => hook.result.current.discardMine());
    expect(options.onReplaced).toHaveBeenCalledWith("他人的版本\n");
    expect(hook.result.current.status).toBe("saved");
    await edit(hook, "再改\n");
    expect(api.update).toHaveBeenLastCalledWith("doc-1", "再改\n", THEIR_TIME);
  });

  it("另存为新文档：同名冲突时序号递增", async () => {
    remoteChanged("他人的版本\n");
    api.create
      .mockRejectedValueOnce(new StorageApiError(NAME_CONFLICT_CODE, HTTP_CONFLICT, "exists"))
      .mockResolvedValueOnce({ uuid: "doc-2", name: "文档（3）" });
    const { hook, options } = setup();
    await edit(hook, "我的修改\n");
    await act(() => hook.result.current.saveAsNew(hook.result.current.currentDraft()));
    expect(api.create.mock.calls.map((call) => call[1])).toEqual(["文档（2）", "文档（3）"]);
    expect(api.create).toHaveBeenLastCalledWith("kb-1", "文档（3）", "我的修改\n");
    expect(options.onSavedAs).toHaveBeenCalledWith({ uuid: "doc-2", name: "文档（3）" });
    expect(api.update).toHaveBeenCalledTimes(1);
  });
});
