import { beforeEach, describe, expect, it, vi } from "vitest";
import { StorageApiError } from "../../api/storageErrors";

const auth = { token: "t" as string | null };
vi.mock("../../api/auth", () => ({
  authManager: { baseUrl: "https://x", getToken: () => auth.token },
}));
const api = {
  listStorageFolders: vi.fn(),
  listStorageObjects: vi.fn(),
  getStorageObjectContent: vi.fn(),
  getStorageObjectDetail: vi.fn(),
  getDocumentMarkdown: vi.fn(),
  searchDocuments: vi.fn(),
  searchDocumentBlocks: vi.fn(),
  getKnowledgeTree: vi.fn(),
  storageJson: vi.fn(),
};
vi.mock("../../api/storageApi", () => ({
  listStorageFolders: () => api.listStorageFolders(),
  listStorageObjects: (...args: unknown[]) => api.listStorageObjects(...args),
  getStorageObjectContent: (id: string) => api.getStorageObjectContent(id),
  storageJson: (path: string) => api.storageJson(path),
}));
vi.mock("../../api/storageDocumentContent", () => ({
  getStorageObjectDetail: (id: string) => api.getStorageObjectDetail(id),
  getDocumentMarkdown: (id: string) => api.getDocumentMarkdown(id),
}));
vi.mock("../../api/storageDocumentsApi", () => ({
  listDocuments: vi.fn(async () => ({ items: [], total: 0 })),
  searchDocuments: (...args: unknown[]) => api.searchDocuments(...args),
  searchDocumentBlocks: (...args: unknown[]) => api.searchDocumentBlocks(...args),
  getKnowledgeTree: (id: string) => api.getKnowledgeTree(id),
}));

/** op=tree 节点：kids 给了就是目录（除非 kind 指定 doc）。 */
const node = (uuid: string, kind: string, children: unknown[] = [], name = uuid) => ({
  object_uuid: uuid,
  name,
  object_kind: kind,
  is_dir: kind === "folder",
  children,
});
const tree = (entry: string, children: unknown[]) => ({
  items: [{ folder_uuid: entry, children }],
  truncated: false,
});

const { DOC_PAGE_BYTES, docPage, handleKb, plainSnippet, resetKbForTest } =
  await import("./bridgeKb");
const { handleKbDownload, resetKbDownloadsForTest, KB_CHUNK_BYTES } =
  await import("./bridgeKbDownload");

const obj = (uuid: string, name: string, kind = "folder") => ({
  uuid,
  name,
  object_kind: kind,
  is_dir: kind === "folder",
  size_bytes: 3,
  updated_at: "2026-10-29",
  created_by: { display_name: "王" },
});
const page = (items: unknown[], total = items.length) => ({ items, total });
const bodyOf = (ack: unknown) => (ack as { body?: unknown }).body;

beforeEach(() => {
  auth.token = "t";
  resetKbForTest();
  resetKbDownloadsForTest();
  for (const fn of Object.values(api)) fn.mockReset();
});

describe("kb requests", () => {
  it("needs a cloud login and maps cloud errors", async () => {
    auth.token = null;
    expect(await handleKb("kb.entries", {})).toEqual({
      ok: false,
      code: "desktop_unavailable",
      message: "电脑上没有登录云端账号",
    });
    auth.token = "t";
    api.listStorageObjects.mockRejectedValue(new StorageApiError(404, 404, "gone"));
    expect(await handleKb("kb.list", { parent_uuid: "p" })).toMatchObject({ code: "not_found" });
    api.listStorageObjects.mockRejectedValue(new StorageApiError(403, 403, "no"));
    expect(await handleKb("kb.list", { parent_uuid: "p" })).toMatchObject({ code: "forbidden" });
    expect(await handleKb("kb.list", { parent_uuid: "p", page_size: 101 })).toMatchObject({
      code: "bad_request",
    });
  });

  it("lists entries by sort order and objects with creator names", async () => {
    api.listStorageFolders.mockResolvedValue([
      { uuid: "b", name: "部门", folder_code: "dept", folder_scope: "department", sort_order: 2 },
      { uuid: "a", name: "我的", folder_code: "mine", folder_scope: "user", sort_order: 1 },
    ]);
    // a：一级有文件、有内容的目录、空目录、只套空目录的目录、容器（一个有文档的库 + 一个空库）。
    api.getKnowledgeTree.mockImplementation(async (entry: string) => {
      if (entry === "b") throw new StorageApiError(403, 403, "no");
      return tree("a", [
        node("f", "file"),
        node("full", "folder", [node("g", "file")]),
        node("empty", "folder"),
        node("nested", "folder", [node("e2", "folder")]),
        node(
          "c",
          "folder",
          [node("k1", "folder", [node("d", "doc")]), node("k2", "folder")],
          "文本知识库",
        ),
      ]);
    });
    const ack = await handleKb("kb.entries", {});
    type Entry = { uuid: string; item_count: number | null; textkb_count: number | null };
    const got = (bodyOf(ack) as { entries: Entry[] }).entries;
    expect(got.map((e) => [e.uuid, e.item_count, e.textkb_count])).toEqual([
      ["a", 3, 1],
      ["b", null, null],
    ]);
    api.listStorageObjects.mockResolvedValue(page([obj("f", "a.pdf", "file")], 7));
    expect(await handleKb("kb.list", { parent_uuid: "a", page: 2 })).toEqual({
      ok: true,
      body: {
        items: [
          {
            uuid: "f",
            name: "a.pdf",
            object_kind: "file",
            is_dir: false,
            size_bytes: 3,
            mime_type: null,
            updated_at: "2026-10-29",
            created_by_name: "王",
            can_write: false,
            can_delete: false,
          },
        ],
        total: 7,
      },
    });
    expect(api.listStorageObjects).toHaveBeenCalledWith("a", 2, 50);
  });

  it("finds the text kb container, its kbs and docs, and searches inside them", async () => {
    api.listStorageObjects.mockImplementation(async (parent: string, _p: number, size: number) => {
      if (parent === "entry") return page([obj("c", "文本知识库")]);
      if (parent === "c") return page([obj("k2", "B"), obj("k1", "A")]);
      if (size === 1) return page([], 99);
      if (parent === "k1") return page([obj("d1", "安装", "doc"), obj("x", "子目录")]);
      return page([]);
    });
    // 文档下挂的文档也算，空目录不算。
    api.getKnowledgeTree.mockResolvedValue(
      tree("entry", [
        node(
          "c",
          "folder",
          [
            node("k1", "folder", [node("d1", "doc", [node("d2", "doc")]), node("x", "folder")]),
            node("k2", "folder"),
          ],
          "文本知识库",
        ),
      ]),
    );
    expect(await handleKb("kb.textkb", { entry_uuid: "entry" })).toEqual({
      ok: true,
      body: {
        container_uuid: "c",
        kbs: [
          { uuid: "k1", name: "A", doc_count: 2 },
          { uuid: "k2", name: "B", doc_count: 0 },
        ],
      },
    });
    const docs = await handleKb("kb.docs", { kb_uuid: "k1" });
    expect(bodyOf(docs)).toMatchObject({ total: 1, items: [{ uuid: "d1", index_status: null }] });

    api.searchDocuments.mockResolvedValue({
      items: [{ object_uuid: "d1", highlight: "<mark>装</mark> &amp; 用" }],
      total: 1,
    });
    api.searchDocumentBlocks.mockResolvedValue({
      items: [
        { object_uuid: "d1", highlight: "步骤", heading_path: ["安装", "一"] },
        { object_uuid: "other", highlight: "云盘里的", heading_path: [] },
      ],
      total: 2,
    });
    const found = await handleKb("kb.search", { query: "装", entry_uuid: "entry" });
    expect(bodyOf(found)).toEqual({
      items: [
        {
          object_uuid: "d1",
          doc_name: "安装",
          kb_uuid: "k1",
          kb_name: "A",
          path: "",
          snippet: "装 & 用",
        },
        {
          object_uuid: "d1",
          doc_name: "安装",
          kb_uuid: "k1",
          kb_name: "A",
          path: "安装 / 一",
          snippet: "步骤",
        },
      ],
      has_more: false,
    });
    // 不给入口：用全部入口的索引，云端搜索不带 folder_uuid。
    resetKbForTest();
    api.listStorageFolders.mockResolvedValue([{ uuid: "entry" }]);
    const all = await handleKb("kb.search", { query: "装" });
    expect((bodyOf(all) as { items: unknown[] }).items).toHaveLength(2);
    expect(api.searchDocuments).toHaveBeenLastCalledWith("装", {
      folderUuid: undefined,
      page: 1,
      pageSize: 20,
    });
    expect(await handleKb("kb.search", { query: " " })).toMatchObject({ code: "bad_request" });

    api.storageJson.mockResolvedValue({ items: [obj("f", "预算.xlsx", "file")], total: 1 });
    const found2 = await handleKb("kb.find", { query: "预算", parent_uuid: "entry" });
    expect(bodyOf(found2)).toMatchObject({ total: 1, items: [{ uuid: "f", name: "预算.xlsx" }] });
    expect(api.storageJson).toHaveBeenCalledWith(
      "/storage/search?name=%E9%A2%84%E7%AE%97&page=1&page_size=50&parent_uuid=entry",
    );
  });

  it("pages long markdown under the frame budget", async () => {
    const text = "中".repeat(40_000);
    const first = docPage(text, 0);
    expect(new TextEncoder().encode(JSON.stringify(first.text)).length).toBeLessThanOrEqual(
      DOC_PAGE_BYTES,
    );
    expect(first.next).toBe(first.text.length);
    api.getStorageObjectDetail.mockResolvedValue({ ...obj("d", "文档", "doc"), name: "文档" });
    api.getDocumentMarkdown.mockResolvedValue("# 标题\n正文");
    expect(await handleKb("kb.doc", { object_uuid: "d" })).toEqual({
      ok: true,
      body: {
        name: "文档",
        updated_at: "2026-10-29",
        can_write: false,
        markdown: "# 标题\n正文",
        offset: 0,
        next_offset: null,
        total_chars: 7,
      },
    });
    expect(plainSnippet("a&lt;b&gt;")).toBe("a<b>");
  });
});

describe("cloud download", () => {
  it("hands out chunks with the sha256 and keeps them per device", async () => {
    const bytes = new Uint8Array(KB_CHUNK_BYTES + 5).fill(7);
    api.getStorageObjectDetail.mockResolvedValue({
      ...obj("o", "图.png", "file"),
      mime_type: "image/png",
      size_bytes: bytes.length,
    });
    api.getStorageObjectContent.mockResolvedValue(new Blob([bytes]));
    const begin = await handleKbDownload("dev1", "file.download.begin", { object_uuid: "o" });
    const body = bodyOf(begin) as Record<string, unknown>;
    expect(body).toMatchObject({
      name: "图.png",
      mime: "image/png",
      size: bytes.length,
      chunks: 2,
    });
    expect(String(body.download_id)).toMatch(/^kd-/);
    const id = body.download_id;
    const last = await handleKbDownload("dev1", "file.download.chunk", { download_id: id, seq: 1 });
    expect(atob((bodyOf(last) as { data: string }).data).length).toBe(5);
    expect(
      await handleKbDownload("dev2", "file.download.chunk", { download_id: id, seq: 0 }),
    ).toMatchObject({ code: "not_found" });
    expect(
      await handleKbDownload("dev1", "file.download.chunk", { download_id: id, seq: 2 }),
    ).toMatchObject({ code: "bad_request" });
    expect(await handleKbDownload("dev1", "file.download.end", { download_id: id })).toEqual({
      ok: true,
    });
    api.getStorageObjectDetail.mockResolvedValue({ ...obj("b", "大", "file"), size_bytes: 21e6 });
    expect(
      await handleKbDownload("dev1", "file.download.begin", { object_uuid: "b" }),
    ).toMatchObject({ code: "too_large" });
  });
});
