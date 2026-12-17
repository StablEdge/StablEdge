import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  createStorageFolder,
  getStorageObjectContent,
  listStorageFolders,
  listStorageObjects,
  replaceStorageFile,
  setStorageObjectVisibility,
  StorageApiError,
  uploadStorageFile,
} from "./storageApi";
import { UPLOAD_PART_MAX_ATTEMPTS } from "./storageConstants";

function failure(status: number, code = status) {
  return new Response(JSON.stringify({ code, message: "failed", data: null }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function envelope(data: unknown, status = 200) {
  return new Response(JSON.stringify({ code: 0, message: "ok", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("storageApi", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    authManagerMock.getActiveCompany.mockReset().mockReturnValue({ companyUuid: "company-1" });
    authManagerMock.getEnterpriseToken.mockReset().mockReturnValue("enterprise-token");
    authManagerMock.agentHeaders
      .mockReset()
      .mockImplementation((extra?: Record<string, string>) => ({
        "Content-Type": "application/json",
        Authorization: "Bearer enterprise-token",
        ...extra,
      }));
    authManagerMock.headers.mockReset().mockReturnValue({
      "Content-Type": "application/json",
      Authorization: "Bearer user-token",
    });
    authManagerMock.ensureFreshToken.mockReset().mockResolvedValue(undefined);
    authManagerMock.establishEnterprise.mockReset().mockResolvedValue(undefined);
    authManagerMock.renewForRetry.mockReset().mockResolvedValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("401 时续期成功则重发同一请求一次", async () => {
    authManagerMock.renewForRetry.mockResolvedValue(true);
    fetchMock.mockResolvedValueOnce(failure(401)).mockResolvedValueOnce(envelope({ items: [] }));

    await expect(listStorageFolders()).resolves.toEqual([]);

    expect(authManagerMock.renewForRetry).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("401 且续期失败时不重发，直接报 401", async () => {
    fetchMock.mockResolvedValueOnce(failure(401));

    await expect(listStorageFolders()).rejects.toMatchObject({ httpStatus: 401, code: 401 });

    expect(authManagerMock.renewForRetry).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("列目录默认不带 object_kind，指定时只请求该种类", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(envelope({ items: [], total: 0 })));

    await listStorageObjects("root-1", 2, 50);
    await listStorageObjects("root-1", 1, 100, "folder");

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://example.test/api/v1/storage/objects?parent_uuid=root-1&page=2&page_size=50",
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "https://example.test/api/v1/storage/objects?parent_uuid=root-1&page=1&page_size=100&object_kind=folder",
    );
  });

  it("列表里的 doc 对象原样保留 object_kind", async () => {
    fetchMock.mockResolvedValue(
      envelope({ items: [{ uuid: "doc-1", name: "总则", object_kind: "doc" }], total: 1 }),
    );

    const page = await listStorageObjects("root-1");

    expect(page.items[0]?.object_kind).toBe("doc");
  });

  it("分片遇到 503 时用同一幂等键重发该分片", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(failure(503))
      .mockResolvedValueOnce(envelope({ status: "uploading", upload_id: "upload-1" }))
      .mockResolvedValueOnce(envelope({ status: "completed", upload_id: "upload-1" }));
    const file = new File([new Uint8Array(8 * 1024 * 1024 + 1)], "large.bin");

    const pending = uploadStorageFile(file, "root-1");
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ status: "completed" });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const forms = fetchMock.mock.calls.map((call) => (call[1] as RequestInit).body as FormData);
    const keys = fetchMock.mock.calls.map(
      (call) => ((call[1] as RequestInit).headers as Record<string, string>)["Idempotency-Key"],
    );
    expect(forms.map((form) => form.get("part_number"))).toEqual(["1", "1", "2"]);
    expect(new Set(keys).size).toBe(1);
    expect(forms[2]?.get("upload_id")).toBe("upload-1");
  });

  it("网络失败重试到上限后抛出原始错误", async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError("network down"));
    const file = new File(["abc"], "a.txt");

    const pending = uploadStorageFile(file, "root-1");
    const assertion = expect(pending).rejects.toThrow("network down");
    await vi.runAllTimersAsync();
    await assertion;

    expect(fetchMock).toHaveBeenCalledTimes(UPLOAD_PART_MAX_ATTEMPTS);
  });

  it("替换文件内容：PATCH /storage/{uuid}，multipart 只带 file 字段", async () => {
    fetchMock.mockResolvedValue(envelope({ uuid: "file 1", name: "a.txt", size_bytes: 4 }));
    const file = new File(["abcd"], "a.txt");

    await expect(replaceStorageFile("file 1", file)).resolves.toMatchObject({ size_bytes: 4 });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://example.test/api/v1/storage/file%201");
    expect(init.method).toBe("PATCH");
    const form = init.body as FormData;
    expect([...form.keys()]).toEqual(["file"]);
    expect((form.get("file") as File).name).toBe("a.txt");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
  });

  it("替换失败：扩展名不一致的 422 原样抛出且不重发，空文件不发请求", async () => {
    fetchMock.mockResolvedValue(failure(422));

    await expect(replaceStorageFile("file-1", new File(["x"], "a.pdf"))).rejects.toMatchObject({
      httpStatus: 422,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(replaceStorageFile("file-1", new File([], "a.txt"))).rejects.toMatchObject({
      reason: "empty_file",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("422 等确定性拒绝不重发", async () => {
    fetchMock.mockResolvedValue(failure(422));
    const file = new File(["abc"], "a.txt");

    await expect(uploadStorageFile(file, "root-1")).rejects.toBeInstanceOf(StorageApiError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("企业知识库入口使用 enterprise token 并解包 data", async () => {
    fetchMock.mockResolvedValue(
      envelope({
        items: [
          {
            uuid: "root-1",
            name: "企业知识库",
            folder_code: "company_knowledge",
            folder_scope: "company",
            parent_uuid: null,
            sort_order: 10,
          },
        ],
        total: 1,
      }),
    );

    const folders = await listStorageFolders();

    expect(folders).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test/api/v1/storage/folders",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer enterprise-token" }),
      }),
    );
  });

  it("创建目录只提交服务端允许的三个字段", async () => {
    fetchMock.mockResolvedValue(
      envelope({
        uuid: "folder-1",
        name: "资料",
        object_kind: "folder",
        parent_uuid: "root-1",
        is_dir: true,
        size_bytes: 0,
      }),
    );

    await createStorageFolder("root-1", "资料");

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({
      object_kind: "folder",
      name: "资料",
      parent_uuid: "root-1",
    });
  });

  it("按对象 UUID 修改文件开放范围", async () => {
    fetchMock.mockResolvedValue(
      envelope({
        uuid: "file-1",
        visibility: "public",
        updated_at: "2026-08-21T23:50:00+08:00",
      }),
    );

    await expect(setStorageObjectVisibility("file-1", "public")).resolves.toMatchObject({
      uuid: "file-1",
      visibility: "public",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test/api/v1/storage/file-1/visibility",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ visibility: "public" }),
      }),
    );
  });

  it("按对象 UUID 获取 inline 文件内容", async () => {
    fetchMock.mockResolvedValue(
      new Response("hello", {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      }),
    );

    const content = await getStorageObjectContent("file-1");

    await expect(content.text()).resolves.toBe("hello");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test/api/v1/storage?object_uuid=file-1&disposition=inline",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer enterprise-token" }),
      }),
    );
  });

  it("普通上传携带小写 SHA-256、parent_uuid，且不手写 multipart Content-Type", async () => {
    fetchMock.mockResolvedValue(
      envelope({
        object: {
          uuid: "file-1",
          name: "a.txt",
          object_kind: "file",
          parent_uuid: "root-1",
          is_dir: false,
          size_bytes: 3,
        },
        deduplicated: false,
      }),
    );
    const file = new File(["abc"], "a.txt", { type: "text/plain" });

    await uploadStorageFile(file, "root-1");

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const form = init.body as FormData;
    expect(form.get("file_hash")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(form.get("parent_uuid")).toBe("root-1");
    expect(init.headers).not.toHaveProperty("Content-Type");
    expect(init.headers).toHaveProperty("Idempotency-Key");
  });

  it("超过 8 MiB 时按固定分片协议上传并沿用 upload_id", async () => {
    fetchMock
      .mockResolvedValueOnce(
        envelope({
          status: "uploading",
          upload_id: "upload-1",
          completed_parts: [1],
          total_parts: 2,
        }),
      )
      .mockResolvedValueOnce(
        envelope({
          status: "completed",
          upload_id: "upload-1",
          object: { uuid: "file-1", name: "large.bin", object_kind: "file" },
        }),
      );
    const file = new File([new Uint8Array(8 * 1024 * 1024 + 1)], "large.bin");

    await uploadStorageFile(file, "root-1");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = (fetchMock.mock.calls[0]?.[1] as RequestInit).body as FormData;
    const second = (fetchMock.mock.calls[1]?.[1] as RequestInit).body as FormData;
    expect(first.get("part_number")).toBe("1");
    expect(first.get("total_parts")).toBe("2");
    expect(first.get("upload_id")).toBeNull();
    expect(second.get("part_number")).toBe("2");
    expect(second.get("upload_id")).toBe("upload-1");
  });
});
