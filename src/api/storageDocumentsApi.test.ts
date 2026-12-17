import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock, authManagerMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  authManagerMock: {
    baseUrl: "https://example.test/api/v1",
    getActiveCompany: vi.fn(),
    getEnterpriseToken: vi.fn(),
    agentHeaders: vi.fn(),
    headers: vi.fn(),
    ensureFreshToken: vi.fn(),
    establishEnterprise: vi.fn(),
    renewForRetry: vi.fn(),
  },
}));

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));
vi.mock("./auth", () => ({ authManager: authManagerMock }));

import {
  getDocumentOutline,
  getDocumentsTextPack,
  getKnowledgeTree,
  listDocumentBacklinks,
  listDocumentGroups,
  listDocuments,
  searchDocumentBlocks,
  searchDocuments,
} from "./storageDocumentsApi";
import {
  DOCUMENTS_DEFAULT_PAGE_SIZE,
  DOCUMENTS_HEADING_PREFIX_MAX_ITEMS,
  DOCUMENTS_HEADING_PREFIX_MAX_LENGTH,
  DOCUMENTS_MAX_PAGE_SIZE,
  DOCUMENTS_NODE_TYPES_MAX,
  DOCUMENTS_QUERY_MAX_LENGTH,
  DOCUMENTS_TEXT_PACK_MAX_OBJECTS,
} from "./storageDocumentsConstants";
import type { BacklinkTarget, DocumentNodeType } from "./storageDocumentsTypes";
import { classifyStorageError, StorageApiError } from "./storageErrors";

const BASE = "https://example.test/api/v1";
const DOCS_URL = `${BASE}/storage/documents`;
const UUID = "0123456789abcdef0123456789abcdef";
const UUID_B = "fedcba9876543210fedcba9876543210";

function envelope(data: unknown, status = 200) {
  return new Response(JSON.stringify({ code: 0, message: "ok", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function failure(status: number, code = status) {
  return new Response(JSON.stringify({ code, message: "failed", data: null }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function lastRequest() {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, { method: string; body?: string }];
  return { url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined };
}

/** 客户端前置校验：抛出 code=422 / httpStatus=0，且不发出请求。 */
async function expectClientValidation(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StorageApiError);
  expect((error as StorageApiError).code).toBe(422);
  expect((error as StorageApiError).httpStatus).toBe(0);
  expect(classifyStorageError(error)).toBe("validation");
  expect(fetchMock).not.toHaveBeenCalled();
}

async function expectKind(promise: Promise<unknown>, kind: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StorageApiError);
  expect(classifyStorageError(error)).toBe(kind);
}

beforeEach(() => {
  fetchMock.mockReset();
  authManagerMock.getActiveCompany.mockReset().mockReturnValue(null);
  authManagerMock.getEnterpriseToken.mockReset().mockReturnValue(null);
  authManagerMock.headers.mockReset().mockReturnValue({
    "Content-Type": "application/json",
    Authorization: "Bearer user-token",
  });
  authManagerMock.ensureFreshToken.mockReset().mockResolvedValue(undefined);
  authManagerMock.renewForRetry.mockReset().mockResolvedValue(false);
});

describe("op=list", () => {
  it("不带 folder_uuid 时只发送 op，并取出 groups", async () => {
    const group = { scope: "company", folder_uuid: UUID, folder_name: "企业知识库", items: [] };
    fetchMock.mockResolvedValueOnce(envelope({ groups: [group] }));

    await expect(listDocumentGroups()).resolves.toEqual([group]);
    expect(lastRequest()).toEqual({ url: DOCS_URL, method: "POST", body: { op: "list" } });
  });

  it("groups 缺失时返回空数组；403 归为 forbidden", async () => {
    fetchMock.mockResolvedValueOnce(envelope({}));
    await expect(listDocumentGroups()).resolves.toEqual([]);

    fetchMock.mockResolvedValueOnce(failure(403));
    await expectKind(listDocumentGroups(), "forbidden");
  });

  it("指定 folder_uuid 时省略未提供的分页字段，并按请求值兜底分页", async () => {
    fetchMock.mockResolvedValueOnce(envelope({ items: [{ object_uuid: UUID }], total: 1 }));

    const page = await listDocuments(UUID);
    expect(lastRequest().body).toEqual({ op: "list", folder_uuid: UUID });
    expect(page).toEqual({
      items: [{ object_uuid: UUID }],
      total: 1,
      page: 1,
      page_size: DOCUMENTS_DEFAULT_PAGE_SIZE,
    });

    fetchMock.mockResolvedValueOnce(envelope({ items: [], total: 0, page: 3, page_size: 50 }));
    await listDocuments(UUID, { page: 3, pageSize: 50 });
    expect(lastRequest().body).toEqual({ op: "list", folder_uuid: UUID, page: 3, page_size: 50 });
  });

  it("folder_uuid 为空或分页越界时不发请求", async () => {
    await expectClientValidation(listDocuments(""));
    await expectClientValidation(listDocuments(UUID, { page: 0 }));
    await expectClientValidation(listDocuments(UUID, { page: 1.5 }));
    await expectClientValidation(listDocuments(UUID, { pageSize: DOCUMENTS_MAX_PAGE_SIZE + 1 }));
    await expectClientValidation(listDocuments(UUID, { pageSize: 0 }));
  });
});

describe("op=search", () => {
  it("只发送 q 与已提供的可选字段，并透传 rank / highlight", async () => {
    const hit = { object_uuid: UUID, rank: 0.8, highlight: "<mark>预算</mark>" };
    fetchMock.mockResolvedValueOnce(envelope({ items: [hit], total: 1, page: 1, page_size: 20 }));

    const page = await searchDocuments("预算");
    expect(lastRequest().body).toEqual({ op: "search", q: "预算" });
    expect(page.items[0]).toEqual(hit);

    fetchMock.mockResolvedValueOnce(envelope({ items: [], total: 0, page: 2, page_size: 10 }));
    await searchDocuments("预算", { folderUuid: UUID, page: 2, pageSize: 10 });
    expect(lastRequest().body).toEqual({
      op: "search",
      q: "预算",
      folder_uuid: UUID,
      page: 2,
      page_size: 10,
    });
  });

  it("纯空白 q 仍交给后端（后端返回空分页），不在前端拦截", async () => {
    fetchMock.mockResolvedValueOnce(envelope({ items: [], total: 0, page: 1, page_size: 20 }));
    await expect(searchDocuments("   ")).resolves.toMatchObject({ items: [], total: 0 });
  });

  it("q 为空或超长、folder_uuid 为空串时不发请求", async () => {
    await expectClientValidation(searchDocuments(""));
    await expectClientValidation(searchDocuments("a".repeat(DOCUMENTS_QUERY_MAX_LENGTH + 1)));
    await expectClientValidation(searchDocuments("预算", { folderUuid: "" }));
  });

  it("q 恰好 100 字符时可以发送", async () => {
    fetchMock.mockResolvedValueOnce(envelope({ items: [], total: 0, page: 1, page_size: 20 }));
    await searchDocuments("a".repeat(DOCUMENTS_QUERY_MAX_LENGTH));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("op=text_pack", () => {
  it("发送 object_uuids 并解析装包结果", async () => {
    const data = {
      items: [{ object_uuid: UUID, name: "制度.docx", content_text: "正文", char_count: 2 }],
      skipped: [{ object_uuid: UUID_B, reason: "not_indexed" }],
      total_chars: 2,
      truncated_by_limit: false,
    };
    fetchMock.mockResolvedValueOnce(envelope(data));

    await expect(getDocumentsTextPack([UUID, UUID_B])).resolves.toEqual(data);
    expect(lastRequest().body).toEqual({ op: "text_pack", object_uuids: [UUID, UUID_B] });
  });

  it("响应字段缺失时兜底，truncated_by_limit 只认 true", async () => {
    fetchMock.mockResolvedValueOnce(envelope({ truncated_by_limit: "yes" }));
    await expect(getDocumentsTextPack([UUID])).resolves.toEqual({
      items: [],
      skipped: [],
      total_chars: 0,
      truncated_by_limit: false,
    });
  });

  it("数量为 0、超过 20 或含非 32 位十六进制 UUID 时不发请求", async () => {
    await expectClientValidation(getDocumentsTextPack([]));
    const tooMany = Array.from({ length: DOCUMENTS_TEXT_PACK_MAX_OBJECTS + 1 }, () => UUID);
    await expectClientValidation(getDocumentsTextPack(tooMany));
    await expectClientValidation(getDocumentsTextPack([UUID, "not-a-uuid"]));
  });

  it("后端报错时抛出 StorageApiError：403 归为 forbidden，后端 422 归为 validation，5xx 归为 provider", async () => {
    fetchMock.mockResolvedValueOnce(failure(403));
    await expectKind(getDocumentsTextPack([UUID]), "forbidden");

    fetchMock.mockResolvedValueOnce(failure(422));
    const rejected = await getDocumentsTextPack([UUID]).then(
      () => null,
      (e: unknown) => e,
    );
    expect(rejected).toBeInstanceOf(StorageApiError);
    expect((rejected as StorageApiError).httpStatus).toBe(422);
    expect(classifyStorageError(rejected)).toBe("validation");

    fetchMock.mockResolvedValueOnce(failure(500, 5000));
    await expectKind(getDocumentsTextPack([UUID]), "provider");
    expect(lastRequest().body).toEqual({ op: "text_pack", object_uuids: [UUID] });
  });
});

describe("op=tree", () => {
  it("未指定入口只发送 op；指定时带 folder_uuid", async () => {
    const tree = { items: [{ folder_uuid: UUID, children: [] }], total: 1, truncated: true };
    fetchMock.mockResolvedValueOnce(envelope(tree));
    await expect(getKnowledgeTree()).resolves.toEqual(tree);
    expect(lastRequest().body).toEqual({ op: "tree" });

    fetchMock.mockResolvedValueOnce(envelope({ items: [], total: 0, truncated: false }));
    await getKnowledgeTree(UUID);
    expect(lastRequest().body).toEqual({ op: "tree", folder_uuid: UUID });
  });

  it("5501 归为 enterprise_unauthorized；空串入口不发请求", async () => {
    fetchMock.mockResolvedValueOnce(failure(403, 5501));
    await expectKind(getKnowledgeTree(), "enterprise_unauthorized");

    fetchMock.mockReset();
    await expectClientValidation(getKnowledgeTree(""));
  });
});

describe("op=outline", () => {
  it("发送 object_uuid，total 缺失时按 items 长度兜底", async () => {
    fetchMock.mockResolvedValueOnce(
      envelope({ items: [{ node_uuid: "n1" }, { node_uuid: "n2" }] }),
    );

    await expect(getDocumentOutline(UUID)).resolves.toEqual({
      items: [{ node_uuid: "n1" }, { node_uuid: "n2" }],
      total: 2,
    });
    expect(lastRequest().body).toEqual({ op: "outline", object_uuid: UUID });
  });

  it("object_uuid 为空不发请求；5xx 归为 provider", async () => {
    await expectClientValidation(getDocumentOutline(""));

    fetchMock.mockResolvedValueOnce(failure(500, 5000));
    await expectKind(getDocumentOutline(UUID), "provider");
  });
});

describe("op=search_blocks", () => {
  it("序列化 node_types / heading_prefix / 分页，并保留调用方给出的空数组", async () => {
    fetchMock.mockResolvedValueOnce(envelope({ items: [], total: 0, page: 1, page_size: 5 }));
    await searchDocumentBlocks("预算", {
      folderUuid: UUID,
      nodeTypes: ["section", "paragraph"],
      headingPrefix: ["第一章", "第二节"],
      page: 1,
      pageSize: 5,
    });
    expect(lastRequest().body).toEqual({
      op: "search_blocks",
      q: "预算",
      folder_uuid: UUID,
      node_types: ["section", "paragraph"],
      heading_prefix: ["第一章", "第二节"],
      page: 1,
      page_size: 5,
    });

    fetchMock.mockResolvedValueOnce(envelope({ items: [], total: 0, page: 1, page_size: 20 }));
    await searchDocumentBlocks("预算", { nodeTypes: [] });
    expect(lastRequest().body).toEqual({ op: "search_blocks", q: "预算", node_types: [] });
  });

  it("node_types / heading_prefix 不合法时不发请求", async () => {
    const unknownType = ["heading"] as unknown as DocumentNodeType[];
    await expectClientValidation(searchDocumentBlocks("q", { nodeTypes: unknownType }));
    const nineTypes = Array.from(
      { length: DOCUMENTS_NODE_TYPES_MAX + 1 },
      () => "section" as const,
    );
    await expectClientValidation(searchDocumentBlocks("q", { nodeTypes: nineTypes }));
    const nineHeadings = Array.from({ length: DOCUMENTS_HEADING_PREFIX_MAX_ITEMS + 1 }, () => "h");
    await expectClientValidation(searchDocumentBlocks("q", { headingPrefix: nineHeadings }));
    const longHeading = "h".repeat(DOCUMENTS_HEADING_PREFIX_MAX_LENGTH + 1);
    await expectClientValidation(searchDocumentBlocks("q", { headingPrefix: [longHeading] }));
    await expectClientValidation(searchDocumentBlocks("q", { headingPrefix: [""] }));
    await expectClientValidation(searchDocumentBlocks(""));
  });
});

describe("op=backlinks", () => {
  it.each<[BacklinkTarget, Record<string, string>]>([
    [{ objectUuid: UUID }, { object_uuid: UUID }],
    [{ nodeUuid: "node-1" }, { node_uuid: "node-1" }],
    [{ blockId: "b-0012" }, { block_id: "b-0012" }],
  ])("目标 %o 序列化为恰好一个字段", async (target, field) => {
    const link = { link_uuid: "l1", source_object_uuid: UUID, source_anchor: {} };
    fetchMock.mockResolvedValueOnce(envelope({ items: [link], total: 1, page: 1, page_size: 20 }));

    const page = await listDocumentBacklinks(target, { page: 1 });
    expect(lastRequest().body).toEqual({ op: "backlinks", ...field, page: 1 });
    expect(page.items).toEqual([link]);
  });

  it("目标为零个、多个或 block_id 非法时不发请求", async () => {
    await expectClientValidation(listDocumentBacklinks({} as BacklinkTarget));
    const two = { objectUuid: UUID, blockId: "b1" } as unknown as BacklinkTarget;
    await expectClientValidation(listDocumentBacklinks(two));
    await expectClientValidation(listDocumentBacklinks({ blockId: "含中文" }));
    await expectClientValidation(listDocumentBacklinks({ blockId: "b".repeat(65) }));
    await expectClientValidation(listDocumentBacklinks({ nodeUuid: "" }));
  });
});
