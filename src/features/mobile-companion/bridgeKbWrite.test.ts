import { beforeEach, describe, expect, it, vi } from "vitest";
import { StorageApiError } from "../../api/storageErrors";

vi.mock("../../api/auth", () => ({
  authManager: { baseUrl: "https://x", getToken: () => "t" },
}));
const api = {
  detail: vi.fn(),
  upload: vi.fn(),
  createFolder: vi.fn(),
  deleteFile: vi.fn(),
  rename: vi.fn(),
  save: vi.fn(),
  createDoc: vi.fn(),
  readFile: vi.fn(),
  listObjects: vi.fn(),
};
vi.mock("../../api/storageApi", () => ({
  uploadStorageFile: (...a: unknown[]) => api.upload(...a),
  createStorageFolder: (...a: unknown[]) => api.createFolder(...a),
  deleteStorageFile: (...a: unknown[]) => api.deleteFile(...a),
  listStorageObjects: (...a: unknown[]) => api.listObjects(...a),
  listStorageFolders: vi.fn(),
  getStorageObjectContent: vi.fn(),
}));
vi.mock("../../api/storageDocumentContent", () => ({
  getStorageObjectDetail: (id: string) => api.detail(id),
  getDocumentMarkdown: vi.fn(),
}));
vi.mock("../../api/storageDocumentsApi", () => ({
  renameDocument: (...a: unknown[]) => api.rename(...a),
  updateDocumentContent: (...a: unknown[]) => api.save(...a),
  createStorageDocument: (...a: unknown[]) => api.createDoc(...a),
  listDocuments: vi.fn(),
  searchDocuments: vi.fn(),
  searchDocumentBlocks: vi.fn(),
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (_cmd: string, args: unknown) => api.readFile(args),
}));

const { handleKbWrite } = await import("./bridgeKbWrite");

const caps = { can_update: true, can_delete: true };
const obj = (uuid: string, kind = "doc", extra: Record<string, unknown> = {}) => ({
  uuid,
  name: uuid,
  object_kind: kind,
  is_dir: kind === "folder",
  size_bytes: 3,
  updated_at: "t1",
  capabilities: caps,
  ...extra,
});
const bodyOf = (ack: unknown) => (ack as { body?: Record<string, unknown> }).body ?? {};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});

describe("kb writes", () => {
  it("uploads the received inbox file to the folder", async () => {
    api.readFile.mockResolvedValue(`data:application/pdf;base64,${btoa("abc")}`);
    api.upload.mockResolvedValue({ object: obj("f", "file") });
    const file = { file_id: "x", name: "a.pdf", mime: "application/pdf", size: 3, path: "/in/a" };
    const ack = await handleKbWrite("kb.upload", { parent_uuid: "p", file });
    expect(bodyOf(ack).object).toMatchObject({ uuid: "f", can_write: true, can_delete: true });
    expect(api.readFile).toHaveBeenCalledWith({ path: "/in/a" });
    const sent = api.upload.mock.calls[0][0] as File;
    expect([sent.name, sent.size, sent.type, api.upload.mock.calls[0][1]]).toEqual([
      "a.pdf",
      3,
      "application/pdf",
      "p",
    ]);
    api.upload.mockRejectedValue(new StorageApiError(409, 409, "same name"));
    expect(await handleKbWrite("kb.upload", { parent_uuid: "p", file })).toMatchObject({
      code: "conflict",
    });
    api.upload.mockRejectedValue(new StorageApiError(413, 413, "quota"));
    expect(await handleKbWrite("kb.upload", { parent_uuid: "p", file })).toMatchObject({
      code: "too_large",
    });
    expect(await handleKbWrite("kb.upload", { parent_uuid: "p" })).toMatchObject({
      code: "bad_request",
    });
  });

  it("renames only docs and deletes only files and docs", async () => {
    api.detail.mockResolvedValue(obj("f", "file"));
    const no = await handleKbWrite("kb.rename", { object_uuid: "f", name: "b" });
    expect(no).toMatchObject({ code: "bad_request" });
    expect((no as { message: string }).message).toContain("rename not supported");
    api.detail.mockResolvedValue(obj("d"));
    api.rename.mockResolvedValue(obj("d", "doc", { capabilities: undefined }));
    const ok = await handleKbWrite("kb.rename", { object_uuid: "d", name: " 新名 " });
    expect(api.rename).toHaveBeenCalledWith("d", "新名");
    expect(bodyOf(ok).object).toMatchObject({ uuid: "d", can_write: true });

    api.detail.mockResolvedValue(obj("dir", "folder"));
    expect(await handleKbWrite("kb.delete", { object_uuid: "dir" })).toMatchObject({
      code: "bad_request",
    });
    api.detail.mockResolvedValue(obj("f", "file"));
    expect(await handleKbWrite("kb.delete", { object_uuid: "f" })).toEqual({ ok: true, body: {} });
    api.deleteFile.mockRejectedValue(new StorageApiError(403, 403, "not yours"));
    expect(await handleKbWrite("kb.delete", { object_uuid: "f" })).toMatchObject({
      code: "forbidden",
    });
  });

  it("saves with a version check and creates docs, folders and text kbs", async () => {
    api.detail.mockResolvedValue(obj("d", "doc", { updated_at: "t2" }));
    const stale = { object_uuid: "d", markdown: "x", base_updated_at: "t1" };
    expect(await handleKbWrite("kb.doc.save", stale)).toMatchObject({ code: "conflict" });
    expect(api.save).not.toHaveBeenCalled();
    api.save.mockResolvedValue(obj("d", "doc", { updated_at: "t3" }));
    expect(await handleKbWrite("kb.doc.save", { object_uuid: "d", markdown: "x" })).toEqual({
      ok: true,
      body: { updated_at: "t3" },
    });

    api.createDoc.mockResolvedValue(obj("n"));
    api.detail.mockResolvedValue(obj("n"));
    await handleKbWrite("kb.doc.create", { parent_uuid: "k", name: "新" });
    expect(api.createDoc).toHaveBeenCalledWith("k", "新", undefined);

    api.listObjects.mockResolvedValue({ items: [], total: 0 });
    api.createFolder.mockImplementation(async (parent: string, n: string) =>
      obj(parent === "e" ? "c" : "kb1", "folder", { name: n }),
    );
    expect(await handleKbWrite("kb.textkb.create", { entry_uuid: "e", name: "手册" })).toEqual({
      ok: true,
      body: { kb: { uuid: "kb1", name: "手册" } },
    });
    expect(api.createFolder.mock.calls).toEqual([
      ["e", "文本知识库"],
      ["c", "手册"],
    ]);
  });
});
