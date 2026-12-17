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
  createStorageDocument,
  moveDocument,
  renameDocument,
  reorderDocument,
  searchDocuments,
  updateDocumentContent,
} from "./storageDocumentsApi";
import { DOCUMENT_CONTENT_MAX_LENGTH, DOCUMENT_NAME_MAX_LENGTH } from "./storageDocumentsConstants";
import { classifyStorageError, isTransientStorageError, StorageApiError } from "./storageErrors";

const BASE = "https://example.test/api/v1";
const DOCS_URL = `${BASE}/storage/documents`;
const UUID = "0123456789abcdef0123456789abcdef";
const PARENT = "fedcba9876543210fedcba9876543210";
const SIBLING = "00112233445566778899aabbccddeeff";
const CONTENT_TIME = "2026-01-02T00:00:00+08:00";

/** §4.1 写接口响应：不含 capabilities。 */
const WRITTEN = {
  uuid: UUID,
  owner_type: "company",
  owner_uuid: PARENT,
  parent_uuid: PARENT,
  name: "总则",
  object_kind: "doc",
  is_dir: false,
  mime_type: "text/markdown; charset=utf-8",
  size_bytes: 12,
  company_uuid: PARENT,
  department_uuid: null,
  department_code: null,
  created_by_user_uuid: PARENT,
  visibility: "private",
  created_at: "2026-01-01T00:00:00+08:00",
  updated_at: "2026-01-01T00:00:00+08:00",
  content_updated_at: CONTENT_TIME,
  created_by: { user_uuid: PARENT, display_name: "张三" },
};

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

async function rejection(promise: Promise<unknown>): Promise<StorageApiError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StorageApiError);
  return error as StorageApiError;
}

async function expectClientValidation(promise: Promise<unknown>) {
  const error = await rejection(promise);
  expect(error.code).toBe(422);
  expect(error.httpStatus).toBe(0);
  expect(classifyStorageError(error)).toBe("validation");
  expect(isTransientStorageError(error)).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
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

describe("PATCH op=update_content", () => {
  it("PATCH 发送 object_uuid 与 content_md，返回 §4.1 对象", async () => {
    fetchMock.mockResolvedValueOnce(envelope(WRITTEN));

    await expect(updateDocumentContent(UUID, "### 第一条\n正文")).resolves.toEqual(WRITTEN);
    expect(lastRequest()).toEqual({
      url: DOCS_URL,
      method: "PATCH",
      body: { op: "update_content", object_uuid: UUID, content_md: "### 第一条\n正文" },
    });
  });

  it("带写入前提时发送 expected_updated_at；前提为空不发送；5502 归为 version_conflict", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(envelope(WRITTEN)));
    await updateDocumentContent(UUID, "x", CONTENT_TIME);
    expect(lastRequest().body).toEqual({
      op: "update_content",
      object_uuid: UUID,
      content_md: "x",
      expected_updated_at: CONTENT_TIME,
    });
    await updateDocumentContent(UUID, "x", null);
    expect(lastRequest().body).not.toHaveProperty("expected_updated_at");
    await updateDocumentContent(UUID, "x", "");
    expect(lastRequest().body).not.toHaveProperty("expected_updated_at");

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 5502,
          message: "conflict",
          data: { error: "STORAGE_VERSION_CONFLICT" },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );
    const error = await rejection(updateDocumentContent(UUID, "x", CONTENT_TIME));
    expect(error.errorTag).toBe("STORAGE_VERSION_CONFLICT");
    expect(classifyStorageError(error)).toBe("version_conflict");
  });

  it("空正文合法；按码点计数，超长 UTF-16 但码点未超限的正文可以发送", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(envelope(WRITTEN)));
    await updateDocumentContent(UUID, "");
    expect(lastRequest().body.content_md).toBe("");

    const emoji = "😀".repeat(DOCUMENT_CONTENT_MAX_LENGTH / 2 + 1);
    expect(emoji.length).toBeGreaterThan(DOCUMENT_CONTENT_MAX_LENGTH);
    await updateDocumentContent(UUID, emoji);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("UUID 非法或正文超过上限时不发请求；后端 404 归为 not_found", async () => {
    await expectClientValidation(updateDocumentContent("short", "x"));
    await expectClientValidation(
      updateDocumentContent(UUID, "a".repeat(DOCUMENT_CONTENT_MAX_LENGTH + 1)),
    );

    fetchMock.mockResolvedValueOnce(failure(404));
    const error = await rejection(updateDocumentContent(UUID, "x"));
    expect(classifyStorageError(error)).toBe("not_found");
  });
});

describe("PATCH op=rename", () => {
  it("原样发送 name（去空白由后端完成）", async () => {
    fetchMock.mockResolvedValueOnce(envelope({ ...WRITTEN, name: "新名称" }));

    await expect(renameDocument(UUID, " 新名称 ")).resolves.toMatchObject({ name: "新名称" });
    expect(lastRequest()).toEqual({
      url: DOCS_URL,
      method: "PATCH",
      body: { op: "rename", object_uuid: UUID, name: " 新名称 " },
    });
  });

  it("带对象版本 updated_at 作为写入前提", async () => {
    fetchMock.mockResolvedValueOnce(envelope(WRITTEN));
    await renameDocument(UUID, "新名称", WRITTEN.updated_at);
    expect(lastRequest().body).toEqual({
      op: "rename",
      object_uuid: UUID,
      name: "新名称",
      expected_updated_at: WRITTEN.updated_at,
    });
  });

  it("名称为空白或超过 255 字符不发请求；同名 409 归为 name_conflict", async () => {
    await expectClientValidation(renameDocument(UUID, "   "));
    await expectClientValidation(renameDocument(UUID, "名".repeat(DOCUMENT_NAME_MAX_LENGTH + 1)));

    fetchMock.mockResolvedValueOnce(failure(409));
    const error = await rejection(renameDocument(UUID, "重名"));
    expect(classifyStorageError(error)).toBe("name_conflict");
    expect(error.httpStatus).toBe(409);
  });
});

describe("PATCH op=move", () => {
  it("发送 object_uuid 与 parent_uuid", async () => {
    fetchMock.mockResolvedValueOnce(envelope(WRITTEN));

    await expect(moveDocument(UUID, PARENT)).resolves.toEqual(WRITTEN);
    // move 不带写入前提
    expect(lastRequest().body).toEqual({ op: "move", object_uuid: UUID, parent_uuid: PARENT });
  });

  it("parent_uuid 非法不发请求；后端 422（循环层级）带回 httpStatus 422", async () => {
    await expectClientValidation(moveDocument(UUID, "parent"));

    fetchMock.mockResolvedValueOnce(failure(422));
    const error = await rejection(moveDocument(UUID, PARENT));
    expect(classifyStorageError(error)).toBe("validation");
    expect(error.httpStatus).toBe(422);
  });
});

describe("PATCH op=reorder", () => {
  it("按锚点发送 before_uuid 或 after_uuid，不带写入前提", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(envelope(WRITTEN)));
    await reorderDocument(UUID, { beforeUuid: SIBLING });
    expect(lastRequest()).toEqual({
      url: DOCS_URL,
      method: "PATCH",
      body: { op: "reorder", object_uuid: UUID, before_uuid: SIBLING },
    });
    await reorderDocument(UUID, { afterUuid: SIBLING });
    expect(lastRequest().body).toEqual({ op: "reorder", object_uuid: UUID, after_uuid: SIBLING });
  });

  it("锚点非法或等于自身时不发请求；位置变化的 409 归为 conflict", async () => {
    await expectClientValidation(reorderDocument(UUID, { beforeUuid: UUID }));
    await expectClientValidation(reorderDocument(UUID, { afterUuid: "bad" }));
    await expectClientValidation(reorderDocument("bad", { afterUuid: SIBLING }));

    fetchMock.mockResolvedValueOnce(failure(409, 4090));
    const error = await rejection(reorderDocument(UUID, { afterUuid: SIBLING }));
    expect(classifyStorageError(error)).toBe("conflict");
  });
});

describe("POST /storage（object_kind=doc）", () => {
  it("省略 contentMd 时不发送 content_md；提供空串时原样发送", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(envelope(WRITTEN)));

    await expect(createStorageDocument(PARENT, "总则")).resolves.toEqual(WRITTEN);
    expect(lastRequest()).toEqual({
      url: `${BASE}/storage`,
      method: "POST",
      body: { object_kind: "doc", name: "总则", parent_uuid: PARENT },
    });

    await createStorageDocument(PARENT, "总则", "");
    expect(lastRequest().body).toEqual({
      object_kind: "doc",
      name: "总则",
      parent_uuid: PARENT,
      content_md: "",
    });
  });

  it("参数非法不发请求；403（出知识库）与 409（同名）分别归类", async () => {
    await expectClientValidation(createStorageDocument("bad", "总则"));
    await expectClientValidation(createStorageDocument(PARENT, ""));
    await expectClientValidation(
      createStorageDocument(PARENT, "总则", "a".repeat(DOCUMENT_CONTENT_MAX_LENGTH + 1)),
    );

    fetchMock.mockResolvedValueOnce(failure(403));
    expect(classifyStorageError(await rejection(createStorageDocument(PARENT, "总则")))).toBe(
      "forbidden",
    );
    fetchMock.mockResolvedValueOnce(failure(409));
    expect(classifyStorageError(await rejection(createStorageDocument(PARENT, "总则")))).toBe(
      "name_conflict",
    );
  });
});

describe("错误映射（方案门禁 G1：403/4501/5501/404/409/413/422）", () => {
  it.each([
    [403, 403, "forbidden"],
    [403, 4501, "real_name_required"],
    [403, 5501, "enterprise_unauthorized"],
    [404, 404, "not_found"],
    [409, 409, "name_conflict"],
    [409, 5502, "version_conflict"],
    [409, 4090, "conflict"],
    [413, 413, "quota"],
    [422, 422, "validation"],
    [502, 5000, "provider"],
  ])("HTTP %i / code %i → %s", async (status, code, kind) => {
    fetchMock.mockResolvedValueOnce(failure(status, code));
    const error = await rejection(searchDocuments("预算"));
    expect(error.code).toBe(code);
    expect(error.httpStatus).toBe(status);
    expect(classifyStorageError(error)).toBe(kind);
  });

  it("非 JSON 的网关错误归为 invalid_envelope 且可重试", async () => {
    fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502 }));
    const error = await rejection(searchDocuments("预算"));
    expect(error.reason).toBe("invalid_envelope");
    expect(isTransientStorageError(error)).toBe(true);
  });

  it("HTTP 200 但业务码非 0 时同样抛错", async () => {
    fetchMock.mockResolvedValueOnce(failure(200, 4501));
    const error = await rejection(updateDocumentContent(UUID, "x"));
    expect(classifyStorageError(error)).toBe("real_name_required");
  });
});
