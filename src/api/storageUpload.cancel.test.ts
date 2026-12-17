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

import { cancelStorageUpload, uploadStorageFile } from "./storageApi";
import { classifyStorageError } from "./storageErrors";

const CHUNK = 8 * 1024 * 1024;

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

type Init = RequestInit & { headers: Record<string, string> };
const initOf = (index: number) => fetchMock.mock.calls[index]?.[1] as Init;
const formOf = (index: number) => initOf(index).body as FormData;
const keyOf = (index: number) => initOf(index).headers["Idempotency-Key"];

function abortError() {
  return new DOMException("aborted", "AbortError");
}

describe("上传取消", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    authManagerMock.getActiveCompany.mockReset().mockReturnValue({ companyUuid: "company-1" });
    authManagerMock.getEnterpriseToken.mockReset().mockReturnValue("enterprise-token");
    authManagerMock.agentHeaders
      .mockReset()
      .mockImplementation((extra?: Record<string, string>) => ({
        Authorization: "Bearer enterprise-token",
        ...extra,
      }));
    authManagerMock.headers.mockReset().mockReturnValue({ Authorization: "Bearer user-token" });
    authManagerMock.ensureFreshToken.mockReset().mockResolvedValue(undefined);
    authManagerMock.establishEnterprise.mockReset().mockResolvedValue(undefined);
    authManagerMock.renewForRetry.mockReset().mockResolvedValue(false);
  });

  it("取消续传会话：表单只带 upload_cancel 与 upload_id，沿用分片的幂等键", async () => {
    const controller = new AbortController();
    fetchMock
      .mockResolvedValueOnce(envelope({ status: "uploading", upload_id: "upload-1" }))
      .mockImplementationOnce(async () => {
        controller.abort();
        throw abortError();
      })
      .mockResolvedValueOnce(envelope({ status: "cancelled", upload_id: "upload-1" }));
    const file = new File([new Uint8Array(CHUNK + 1)], "large.bin");

    const error = await uploadStorageFile(file, "root-1", undefined, controller.signal).catch(
      (e: unknown) => e,
    );
    expect(classifyStorageError(error)).toBe("upload_cancelled");
    // 分片请求收到了 signal，能被中止
    expect(initOf(1).signal).toBe(controller.signal);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const cancel = formOf(2);
    expect([...cancel.keys()].sort()).toEqual(["upload_cancel", "upload_id"]);
    expect(cancel.get("upload_cancel")).toBe("true");
    expect(cancel.get("upload_id")).toBe("upload-1");
    expect(keyOf(2)).toBe(keyOf(0));
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("单次上传被中止：只中止请求，不发取消，不重试", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementationOnce(async () => {
      controller.abort();
      throw abortError();
    });
    const error = await uploadStorageFile(
      new File(["abc"], "a.txt"),
      "root-1",
      undefined,
      controller.signal,
    ).catch((e: unknown) => e);
    expect(classifyStorageError(error)).toBe("upload_cancelled");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("开始前已取消时不发请求", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await uploadStorageFile(
      new File(["abc"], "a.txt"),
      "root-1",
      undefined,
      controller.signal,
    ).catch((e: unknown) => e);
    expect(classifyStorageError(error)).toBe("upload_cancelled");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("取消时会话已完成或已过期（409）静默，不抛错", async () => {
    fetchMock.mockResolvedValueOnce(failure(409, 4090));
    await expect(cancelStorageUpload("upload-1", "key-1")).resolves.toBeUndefined();
    expect(keyOf(0)).toBe("key-1");
  });

  it("每次上传换新的幂等键：取消后重新上传不复用旧键", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(envelope({ status: "completed", uuid: "file-1" })),
    );
    await uploadStorageFile(new File(["abc"], "a.txt"), "root-1");
    await uploadStorageFile(new File(["abc"], "a.txt"), "root-1");
    expect(keyOf(0)).toBeTruthy();
    expect(keyOf(1)).not.toBe(keyOf(0));
  });
});
