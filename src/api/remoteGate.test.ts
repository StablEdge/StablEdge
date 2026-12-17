/**
 * 远端服务闸门：Me 形态在发请求前拒绝 UB / DAB，团队版放行（总对齐稿 v0.3 §2、§9）。
 * 能力位是模块求值时的常量，所以每个用例重置模块后动态导入。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("remoteGate", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("Me 形态：UB 与 DAB 都在发请求前拒绝，请求函数不被调用", async () => {
    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
    const { assertRemoteServiceEnabled, RemoteServiceDisabledError, remoteServiceEnabled } =
      await import("./remoteGate");
    expect(remoteServiceEnabled("api")).toBe(false);
    expect(remoteServiceEnabled("dab")).toBe(false);
    expect(() => assertRemoteServiceEnabled("dab")).toThrow(RemoteServiceDisabledError);

    const { AuthManagerRefresh } = await import("./auth/AuthManagerRefresh");
    const doRequest = vi.fn(async () => new Response("{}"));
    const manager = Object.create(AuthManagerRefresh.prototype) as InstanceType<
      typeof AuthManagerRefresh
    >;
    await expect(manager.responseWithRetry(doRequest, false, false, "dab")).rejects.toMatchObject({
      name: "RemoteServiceDisabledError",
      service: "dab",
    });
    await expect(manager.requestWithRetry(doRequest, false)).rejects.toMatchObject({
      service: "api",
    });
    expect(doRequest).not.toHaveBeenCalled();
  });

  it("团队版：两个服务都放行", async () => {
    const { assertRemoteServiceEnabled, remoteServiceEnabled } = await import("./remoteGate");
    expect(remoteServiceEnabled("api")).toBe(true);
    expect(remoteServiceEnabled("dab")).toBe(true);
    expect(() => assertRemoteServiceEnabled("api")).not.toThrow();
  });
});
