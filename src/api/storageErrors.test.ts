import { describe, expect, it } from "vitest";
import {
  classifyStorageError,
  isStorageConflict,
  isTransientStorageError,
  StorageApiError,
} from "./storageErrors";

describe("classifyStorageError", () => {
  it.each([
    [new StorageApiError(5501, 403, "x"), "enterprise_unauthorized"],
    [new StorageApiError(4501, 403, "x"), "real_name_required"],
    [new StorageApiError(4506, 403, "x"), "real_name_required"],
    [new StorageApiError(401, 401, "x"), "unauthorized"],
    [new StorageApiError(403, 403, "x"), "forbidden"],
    [new StorageApiError(404, 404, "x"), "not_found"],
    [new StorageApiError(409, 409, "x"), "name_conflict"],
    [new StorageApiError(5502, 409, "x"), "version_conflict"],
    [
      new StorageApiError(4090, 409, "x", undefined, "STORAGE_VERSION_CONFLICT"),
      "version_conflict",
    ],
    [new StorageApiError(4091, 409, "x"), "conflict"],
    [new StorageApiError(413, 413, "x"), "quota"],
    [new StorageApiError(422, 422, "x"), "validation"],
    [new StorageApiError(503, 503, "x"), "provider"],
    [new StorageApiError(-502, 502, "x", "invalid_envelope"), "invalid_envelope"],
    [new StorageApiError(422, 422, "x", "empty_file"), "empty_file"],
    [new StorageApiError(1234, 400, "x"), "generic"],
    [new TypeError("fetch failed"), "network"],
  ] as const)("%o → %s", (error, kind) => {
    expect(classifyStorageError(error)).toBe(kind);
  });

  it("业务码优先于 HTTP 状态：403 + 5501 不算普通 forbidden", () => {
    expect(classifyStorageError(new StorageApiError(5501, 403, "x"))).not.toBe("forbidden");
  });

  it("409 不一律当作版本过期：只有 5502 / STORAGE_VERSION_CONFLICT 才是写入前提失败", () => {
    expect(classifyStorageError(new StorageApiError(409, 409, "x"))).not.toBe("version_conflict");
    expect(classifyStorageError(new StorageApiError(4091, 409, "x"))).not.toBe("version_conflict");
  });

  it("用户取消上传单独归类，不算失败", () => {
    expect(classifyStorageError(new StorageApiError(0, 0, "x", "upload_cancelled"))).toBe(
      "upload_cancelled",
    );
  });
});

describe("isStorageConflict", () => {
  it("所有后端 409 都算，客户端原因与其他状态不算", () => {
    expect(isStorageConflict(new StorageApiError(409, 409, "x"))).toBe(true);
    expect(isStorageConflict(new StorageApiError(5502, 409, "x"))).toBe(true);
    expect(isStorageConflict(new StorageApiError(4091, 409, "x"))).toBe(true);
    expect(isStorageConflict(new StorageApiError(403, 403, "x"))).toBe(false);
    expect(isStorageConflict(new StorageApiError(0, 0, "x", "upload_cancelled"))).toBe(false);
    expect(isStorageConflict(new TypeError("x"))).toBe(false);
  });
});

describe("isTransientStorageError", () => {
  it("响应前的网络失败与 5xx 可重发", () => {
    expect(isTransientStorageError(new TypeError("fetch failed"))).toBe(true);
    expect(isTransientStorageError(new StorageApiError(503, 503, "x"))).toBe(true);
    expect(isTransientStorageError(new StorageApiError(-502, 502, "x", "invalid_envelope"))).toBe(
      true,
    );
  });

  it("4xx 与客户端预检失败不重发", () => {
    expect(isTransientStorageError(new StorageApiError(409, 409, "x"))).toBe(false);
    expect(isTransientStorageError(new StorageApiError(-413, 413, "x", "invalid_envelope"))).toBe(
      false,
    );
    expect(isTransientStorageError(new StorageApiError(0, 0, "x", "route_unavailable"))).toBe(
      false,
    );
    expect(isTransientStorageError(new StorageApiError(0, 0, "x", "upload_timeout"))).toBe(false);
  });
});
