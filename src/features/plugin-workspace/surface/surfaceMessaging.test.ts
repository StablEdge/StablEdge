import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { PLUGIN_SURFACE_KIND, type PluginSurfaceHostKind } from "./pluginSurfaceConstants";
import { registerPluginSurface } from "./pluginSurfaceRegistry";
import type { PluginSurfaceContext, PluginSurfaceRequest } from "./pluginSurfaceTypes";
import {
  MAX_SURFACE_MESSAGE_BYTES,
  SURFACE_WINDOW_HANDLE_CONTEXT_KEY,
  deliverSurfaceMessageLocally,
  isJsonValue,
  parseSurfaceMessageParams,
} from "./surfaceMessaging";
import {
  createSurfaceMessageHandler,
  installPluginSurfaceMessaging,
} from "./surfaceMessagingRuntime";
import { defaultPluginSurfaceMethodRouter } from "./surfaceMethodRouter";

const PLUGIN_A = "dev.alpha";
const PLUGIN_B = "dev.beta";

interface Received {
  instanceId: string;
  event: string;
  payload: unknown;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function mount(
  received: Received[],
  instanceId: string,
  pluginId: string,
  surfaceKind: PluginSurfaceHostKind,
  windowHandle?: string,
): PluginSurfaceContext {
  const context: PluginSurfaceContext = {
    pluginId,
    workspaceId: "main",
    instanceId,
    surfaceKind,
    ...(windowHandle
      ? { initialContext: { [SURFACE_WINDOW_HANDLE_CONTEXT_KEY]: windowHandle } }
      : {}),
  };
  cleanups.push(
    registerPluginSurface(context, `nonce-${instanceId}`, {
      postEvent: (event, payload) => received.push({ instanceId, event, payload }),
    }),
  );
  return context;
}

function request(
  context: PluginSurfaceContext,
  params: Record<string, unknown>,
): PluginSurfaceRequest {
  return {
    envelope: {
      protocol_version: "1.0",
      instance_id: context.instanceId,
      nonce: `nonce-${context.instanceId}`,
      request_id: "request-0001",
      method: PLUGIN_WORKSPACE_METHOD.SURFACE_POST_MESSAGE,
      params,
    },
    context,
  };
}

function mountFamily(received: Received[]) {
  return {
    panel: mount(received, "panel-a", PLUGIN_A, PLUGIN_SURFACE_KIND.WORKSPACE),
    page: mount(received, "page-a", PLUGIN_A, PLUGIN_SURFACE_KIND.PAGE),
    win1: mount(received, "window-a1", PLUGIN_A, PLUGIN_SURFACE_KIND.WINDOW, "handle-a1-000000"),
    win2: mount(received, "window-a2", PLUGIN_A, PLUGIN_SURFACE_KIND.WINDOW, "handle-a2-000000"),
    other: mount(received, "panel-b", PLUGIN_B, PLUGIN_SURFACE_KIND.WORKSPACE),
  };
}

describe("surface messaging (W4) within one webview", () => {
  it("delivers to every other surface of the same plugin, never to the sender or other plugins", async () => {
    const received: Received[] = [];
    const { panel } = mountFamily(received);
    const handler = createSurfaceMessageHandler({ forward: null });
    await expect(handler(request(panel, { target: "all", data: { n: 1 } }))).resolves.toEqual({});
    expect(received.map((item) => item.instanceId).sort()).toEqual([
      "page-a",
      "window-a1",
      "window-a2",
    ]);
    for (const item of received) {
      expect(item.event).toBe(PLUGIN_WORKSPACE_EVENT.SURFACE_MESSAGE);
      expect(item.payload).toEqual({ from: { surface_kind: "workspace" }, data: { n: 1 } });
    }
  });

  it("filters by surface kind and by window handle", async () => {
    const received: Received[] = [];
    const { panel, win1 } = mountFamily(received);
    const handler = createSurfaceMessageHandler({ forward: null });

    await handler(request(panel, { target: "window", data: "w" }));
    expect(received.map((item) => item.instanceId).sort()).toEqual(["window-a1", "window-a2"]);

    received.length = 0;
    await handler(request(panel, { target: "window", window_handle: "handle-a2-000000", data: 2 }));
    expect(received.map((item) => item.instanceId)).toEqual(["window-a2"]);

    received.length = 0;
    await handler(request(win1, { target: "workspace", data: true }));
    expect(received).toEqual([
      {
        instanceId: "panel-a",
        event: PLUGIN_WORKSPACE_EVENT.SURFACE_MESSAGE,
        payload: {
          from: { surface_kind: "window", window_handle: "handle-a1-000000" },
          data: true,
        },
      },
    ]);
  });

  it("silently drops messages to a missing window", async () => {
    const received: Received[] = [];
    const { panel } = mountFamily(received);
    const handler = createSurfaceMessageHandler({ forward: null });
    await expect(
      handler(request(panel, { target: "window", window_handle: "gone-handle-0000", data: 1 })),
    ).resolves.toEqual({});
    expect(received).toEqual([]);
  });

  it("uses the host-decided sender identity instead of local guesses", async () => {
    const received: Received[] = [];
    const { panel } = mountFamily(received);
    const forward = vi.fn(async () => ({ surface_kind: "page" as const }));
    const handler = createSurfaceMessageHandler({ forward });
    await handler(request(panel, { target: "window", data: null }));
    expect(forward).toHaveBeenCalledWith({
      instanceId: "panel-a",
      senderKind: "workspace",
      target: "window",
      windowHandle: undefined,
      data: null,
    });
    expect(received[0]?.payload).toEqual({ from: { surface_kind: "page" }, data: null });
  });

  it("does not deliver locally when the host rejects the message", async () => {
    const received: Received[] = [];
    const { panel } = mountFamily(received);
    const rejection = Object.assign(new Error("rate"), {
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_SURFACE_MESSAGE_RATE_LIMITED,
    });
    const handler = createSurfaceMessageHandler({ forward: () => Promise.reject(rejection) });
    await expect(handler(request(panel, { target: "all", data: 1 }))).rejects.toBe(rejection);
    expect(received).toEqual([]);
  });

  it("delivers messages forwarded from other windows without an exclusion", () => {
    const received: Received[] = [];
    mountFamily(received);
    const count = deliverSurfaceMessageLocally({
      pluginId: PLUGIN_A,
      target: "all",
      from: { surface_kind: "window", window_handle: "remote-handle-00" },
      data: "hi",
    });
    expect(count).toBe(4);
    expect(received.some((item) => item.instanceId === "panel-b")).toBe(false);
  });

  it("is reachable through the default router once installed", async () => {
    const received: Received[] = [];
    const { panel } = mountFamily(received);
    cleanups.push(installPluginSurfaceMessaging({ forward: null }));
    await defaultPluginSurfaceMethodRouter(request(panel, { target: "page", data: [1, 2] }));
    expect(received.map((item) => item.instanceId)).toEqual(["page-a"]);
  });
});

describe("surface message validation", () => {
  it("rejects unknown targets and handle/target mismatches", () => {
    expect(() => parseSurfaceMessageParams({ target: "profile", data: 1 })).toThrow(
      expect.objectContaining({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_SURFACE_MESSAGE_INVALID }),
    );
    expect(() =>
      parseSurfaceMessageParams({ target: "all", window_handle: "handle-a1-000000", data: 1 }),
    ).toThrow(
      expect.objectContaining({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_SURFACE_MESSAGE_INVALID }),
    );
    expect(() => parseSurfaceMessageParams({ target: "all" })).toThrow(
      expect.objectContaining({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_SURFACE_MESSAGE_INVALID }),
    );
  });

  it("accepts only JSON round-trippable data", () => {
    expect(isJsonValue({ a: [1, "x", null, true] })).toBe(true);
    expect(isJsonValue(Number.NaN)).toBe(false);
    expect(isJsonValue(new Date())).toBe(false);
    expect(isJsonValue({ f: () => 1 })).toBe(false);
    expect(isJsonValue(undefined)).toBe(false);
  });

  it("rejects messages over 64 KiB", () => {
    const fits = "a".repeat(MAX_SURFACE_MESSAGE_BYTES - 2);
    expect(parseSurfaceMessageParams({ target: "all", data: fits }).data).toBe(fits);
    expect(() => parseSurfaceMessageParams({ target: "all", data: `${fits}a` })).toThrow(
      expect.objectContaining({
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_SURFACE_MESSAGE_TOO_LARGE,
        details: {
          actualBytes: MAX_SURFACE_MESSAGE_BYTES + 1,
          limitBytes: MAX_SURFACE_MESSAGE_BYTES,
        },
      }),
    );
  });
});
