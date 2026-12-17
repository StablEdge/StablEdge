import { describe, expect, it } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { PLUGIN_SURFACE_KIND } from "./pluginSurfaceConstants";
import type { PluginSurfaceRequest } from "./pluginSurfaceTypes";
import {
  PLUGIN_SURFACE_ROUTED_METHODS,
  currentPluginSurfaceMethodRouter,
  defaultPluginSurfaceMethodRouter,
  hasPluginSurfaceMethodHandler,
  installPluginSurfaceMethodRouter,
  registerPluginSurfaceMethodHandler,
} from "./surfaceMethodRouter";

function request(method: string): PluginSurfaceRequest {
  return {
    envelope: {
      protocol_version: "1.0",
      instance_id: "i",
      nonce: "n",
      request_id: "request-1",
      method,
      params: {},
    },
    context: {
      pluginId: "p",
      workspaceId: "w",
      instanceId: "i",
      surfaceKind: PLUGIN_SURFACE_KIND.WORKSPACE,
    },
  };
}

describe("surfaceMethodRouter", () => {
  it("routes every reserved window.* method plus profile.set_status", () => {
    const windowMethods = Object.values(PLUGIN_WORKSPACE_METHOD).filter((method) =>
      method.startsWith("window."),
    );
    expect(windowMethods.length).toBeGreaterThan(0);
    for (const method of windowMethods)
      expect(PLUGIN_SURFACE_ROUTED_METHODS.has(method)).toBe(true);
    expect(PLUGIN_SURFACE_ROUTED_METHODS.has(PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS)).toBe(
      true,
    );
    expect(PLUGIN_SURFACE_ROUTED_METHODS.has(PLUGIN_WORKSPACE_METHOD.BRIDGE_READY)).toBe(false);
  });

  it("routes the three account.* methods (Q459) but no agent.* method", () => {
    for (const method of [
      PLUGIN_WORKSPACE_METHOD.ACCOUNT_BALANCE_GET,
      PLUGIN_WORKSPACE_METHOD.ACCOUNT_USAGE_BY_MODEL,
      PLUGIN_WORKSPACE_METHOD.ACCOUNT_USAGE_GET,
    ]) {
      expect(PLUGIN_SURFACE_ROUTED_METHODS.has(method)).toBe(true);
    }
    const accountMethods = [...PLUGIN_SURFACE_ROUTED_METHODS].filter((method) =>
      method.startsWith("account."),
    );
    expect(accountMethods).toHaveLength(3);
    expect([...PLUGIN_SURFACE_ROUTED_METHODS].some((method) => method.startsWith("agent."))).toBe(
      false,
    );
  });

  it("routes chat.insert_chip and rejects it while no handler is registered", async () => {
    const method = PLUGIN_WORKSPACE_METHOD.CHAT_INSERT_CHIP;
    expect(PLUGIN_SURFACE_ROUTED_METHODS.has(method)).toBe(true);
    expect(hasPluginSurfaceMethodHandler(method)).toBe(false);
    await expect(defaultPluginSurfaceMethodRouter(request(method))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
  });

  it("rejects an unregistered account.* method with INVALID_REQUEST", async () => {
    await expect(
      defaultPluginSurfaceMethodRouter(request(PLUGIN_WORKSPACE_METHOD.ACCOUNT_BALANCE_GET)),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST });
  });

  it("rejects with INVALID_REQUEST by default", async () => {
    await expect(
      defaultPluginSurfaceMethodRouter(request(PLUGIN_WORKSPACE_METHOD.WINDOW_OPEN)),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST });
  });

  it("installs and restores an injected router", () => {
    const injected = async () => ({});
    const restore = installPluginSurfaceMethodRouter(injected);
    expect(currentPluginSurfaceMethodRouter()).toBe(injected);
    restore();
    expect(currentPluginSurfaceMethodRouter()).toBe(defaultPluginSurfaceMethodRouter);
  });

  it("dispatches each method to its own registered handler", async () => {
    const offWindow = registerPluginSurfaceMethodHandler(
      PLUGIN_WORKSPACE_METHOD.WINDOW_OPEN,
      async () => ({ window_handle: "h" }),
    );
    const offProfile = registerPluginSurfaceMethodHandler(
      PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS,
      async () => ({ ok: "profile" }),
    );
    await expect(
      defaultPluginSurfaceMethodRouter(request(PLUGIN_WORKSPACE_METHOD.WINDOW_OPEN)),
    ).resolves.toEqual({ window_handle: "h" });
    await expect(
      defaultPluginSurfaceMethodRouter(request(PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS)),
    ).resolves.toEqual({ ok: "profile" });
    await expect(
      defaultPluginSurfaceMethodRouter(request(PLUGIN_WORKSPACE_METHOD.WINDOW_CLOSE)),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST });
    offWindow();
    offProfile();
  });

  it("unregisters only its own handler and falls back to rejection when empty", async () => {
    const method = PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS;
    const offFirst = registerPluginSurfaceMethodHandler(method, async () => "first");
    const offSecond = registerPluginSurfaceMethodHandler(method, async () => "second");
    await expect(defaultPluginSurfaceMethodRouter(request(method))).resolves.toBe("second");
    offFirst();
    await expect(defaultPluginSurfaceMethodRouter(request(method))).resolves.toBe("second");
    offSecond();
    offSecond();
    expect(hasPluginSurfaceMethodHandler(method)).toBe(false);
    await expect(defaultPluginSurfaceMethodRouter(request(method))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
  });

  it("treats repeated registration of the same function as separate entries", async () => {
    const method = PLUGIN_WORKSPACE_METHOD.WINDOW_FOCUS;
    const handler = async () => "same";
    const offA = registerPluginSurfaceMethodHandler(method, handler);
    const offB = registerPluginSurfaceMethodHandler(method, handler);
    offA();
    expect(hasPluginSurfaceMethodHandler(method)).toBe(true);
    offB();
    expect(hasPluginSurfaceMethodHandler(method)).toBe(false);
  });

  it("refuses to register non-routed methods", () => {
    expect(() =>
      registerPluginSurfaceMethodHandler(PLUGIN_WORKSPACE_METHOD.BRIDGE_READY, async () => null),
    ).toThrow();
  });
});
