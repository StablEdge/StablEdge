import { describe, expect, it, vi } from "vitest";
import { DAB_ERROR_CODE, DabHttpError } from "../../entities/errors";
import { AuthManagerRefresh } from "./AuthManagerRefresh";
import { PASSWORD_CHANGED_SOURCE, onPasswordChangedDetected } from "./passwordChanged";

class TestAuthManager extends AuthManagerRefresh {}

describe("AuthManagerRefresh DAB 401 boundary", () => {
  it("does not renew or logout for an upstream provider 401", async () => {
    const manager = new TestAuthManager();
    const renew = vi.spyOn(manager, "renewForRetry").mockResolvedValue(true);
    const request = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          detail: {
            code: DAB_ERROR_CODE.PROVIDER_AUTH_FAILED,
            message: "provider rejected credentials",
            retryable: false,
            upstream_http_status: 401,
          },
        }),
        { status: 401 },
      ),
    );

    await expect(manager.responseWithRetry(request, false, false, "dab")).rejects.toBeInstanceOf(
      DabHttpError,
    );
    expect(renew).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
  });

  it("renews an outer DAB user JWT 401 once", async () => {
    const manager = new TestAuthManager();
    const renew = vi.spyOn(manager, "renewForRetry").mockResolvedValue(true);
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));

    const response = await manager.responseWithRetry(request, false, false, "dab");

    expect(response.status).toBe(200);
    expect(renew).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not replay when the host hands back the same token", async () => {
    const manager = new TestAuthManager();
    // 宿主给回同一份 token 说明这次 401 不是过期造成的；重放只会再撞一次 401。
    const renew = vi.spyOn(manager, "renewForRetry").mockResolvedValue(false);
    const request = vi.fn().mockResolvedValue(new Response("unauthorized", { status: 401 }));

    await expect(manager.responseWithRetry(request, false, false, "dab")).rejects.toThrow();
    expect(renew).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
  });
});

describe("AuthManagerRefresh 403 缺企业上下文", () => {
  const forbidden = (body: unknown) => new Response(JSON.stringify(body), { status: 403 });

  it.each([
    ["UB ABAC 信封", { code: 403, message: "missing abac context", data: null }],
    ["DAB detail 文本", { detail: "enterprise context required" }],
  ])("%s：建立企业上下文后重放一次", async (_label, body) => {
    const manager = new TestAuthManager();
    const establish = vi.spyOn(manager, "establishEnterprise").mockResolvedValue(null);
    const request = vi
      .fn()
      .mockResolvedValueOnce(forbidden(body))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));

    expect((await manager.responseWithRetry(request, false)).status).toBe(200);
    expect(establish).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("别的 403 不建立企业上下文", async () => {
    const manager = new TestAuthManager();
    const establish = vi.spyOn(manager, "establishEnterprise").mockResolvedValue(null);
    const request = vi.fn().mockResolvedValue(forbidden({ code: 403, message: "forbidden" }));

    await expect(manager.responseWithRetry(request, false)).rejects.toThrow();
    expect(establish).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
  });
});

describe("AuthManagerRefresh 他处改密 401（0077）", () => {
  const UB_PASSWORD_CHANGED = {
    code: 401,
    message: "token revoked",
    data: { error: "PASSWORD_CHANGED", request_id: "r1", details: {} },
  };
  const DAB_PASSWORD_CHANGED = {
    detail: { code: 401, message: "token revoked", error: "PASSWORD_CHANGED" },
  };
  const unauthorized = (body: unknown) => new Response(JSON.stringify(body), { status: 401 });

  it.each([
    ["UB", "api" as const, UB_PASSWORD_CHANGED],
    ["DAB", "dab" as const, DAB_PASSWORD_CHANGED],
  ])("%s：上报一次、不续期、不重放，照常抛错", async (_label, service, body) => {
    const listener = vi.fn();
    const dispose = onPasswordChangedDetected(listener);
    const manager = new TestAuthManager();
    const renew = vi.spyOn(manager, "renewForRetry").mockResolvedValue(true);
    const request = vi.fn().mockResolvedValue(unauthorized(body));
    try {
      await expect(manager.responseWithRetry(request, false, false, service)).rejects.toThrow();
    } finally {
      dispose();
    }
    expect(listener).toHaveBeenCalledExactlyOnceWith(PASSWORD_CHANGED_SOURCE.HTTP);
    expect(renew).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
  });

  it("普通吊销 401（data=null）不上报，仍续期重放一次", async () => {
    const listener = vi.fn();
    const dispose = onPasswordChangedDetected(listener);
    const manager = new TestAuthManager();
    const renew = vi.spyOn(manager, "renewForRetry").mockResolvedValue(true);
    const request = vi
      .fn()
      .mockResolvedValueOnce(unauthorized({ code: 401, message: "token revoked", data: null }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    try {
      expect((await manager.responseWithRetry(request, false)).status).toBe(200);
    } finally {
      dispose();
    }
    expect(listener).not.toHaveBeenCalled();
    expect(renew).toHaveBeenCalledOnce();
  });

  it("登录类路径（isAuthPath）不上报", async () => {
    const listener = vi.fn();
    const dispose = onPasswordChangedDetected(listener);
    const manager = new TestAuthManager();
    const request = vi.fn().mockResolvedValue(unauthorized(UB_PASSWORD_CHANGED));
    try {
      await expect(manager.responseWithRetry(request, true)).rejects.toThrow();
    } finally {
      dispose();
    }
    expect(listener).not.toHaveBeenCalled();
  });
});
