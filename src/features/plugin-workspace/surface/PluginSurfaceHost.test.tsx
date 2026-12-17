import { render, waitFor } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import {
  A,
  attachFrame,
  B,
  echoHandler,
  host,
  PLUGIN,
  replyTo,
  resetRequestSequence,
  send,
} from "./pluginSurfaceHostTestUtils";
import { broadcastPluginSurfaceEvent, isPluginSurfaceLive } from "./pluginSurfaceRegistry";
import type { PluginSurfaceRequestHandler } from "./pluginSurfaceTypes";
import { installPluginSurfaceMethodRouter } from "./surfaceMethodRouter";

vi.mock("../../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({}),
}));

describe("PluginSurfaceHost", () => {
  beforeEach(() => {
    resetRequestSequence();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps two instances of the same plugin isolated", async () => {
    const handlerA = vi.fn(echoHandler);
    const handlerB = vi.fn(echoHandler);
    const view = render(
      <div>
        {host(A, handlerA)}
        {host(B, handlerB)}
      </div>,
    );
    const a = attachFrame(view.container, A.id);
    const b = attachFrame(view.container, B.id);

    const fromA = await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect((await replyTo(a.posted, fromA)).result).toMatchObject({ instance: A.id });
    expect(b.posted).toHaveLength(0);
    expect(handlerB).not.toHaveBeenCalled();

    // A 的 iframe 冒用 B 的 instance / nonce：来源对不上，两边都不应答。
    const spoof = await send(a.contentWindow, B, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    // B 的 iframe 拿 A 的 nonce：nonce 对不上 B 的会话。
    const wrongNonce = await send(
      b.contentWindow,
      B,
      PLUGIN_WORKSPACE_METHOD.BRIDGE_READY,
      {},
      {
        nonce: A.nonce,
      },
    );
    expect(a.posted.some((message) => message.request_id === spoof)).toBe(false);
    expect(b.posted.some((message) => message.request_id === spoof)).toBe(false);
    expect(b.posted.some((message) => message.request_id === wrongNonce)).toBe(false);
    expect(handlerB).not.toHaveBeenCalled();

    const fromB = await send(b.contentWindow, B, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect((await replyTo(b.posted, fromB)).result).toMatchObject({ instance: B.id });
    expect(a.posted.every((message) => message.instance_id === A.id)).toBe(true);
    expect(b.posted.every((message) => message.instance_id === B.id)).toBe(true);
  });

  it("broadcasts host events to every live instance of the plugin only", async () => {
    const view = render(
      <div>
        {host(A, echoHandler)}
        {host(B, echoHandler)}
      </div>,
    );
    const a = attachFrame(view.container, A.id);
    const b = attachFrame(view.container, B.id);
    expect(broadcastPluginSurfaceEvent(PLUGIN, "window.opened", { window_id: "w" })).toBe(2);
    expect(broadcastPluginSurfaceEvent("com.example.other", "window.opened", {})).toBe(0);
    expect(a.posted).toEqual([
      expect.objectContaining({ instance_id: A.id, event: "window.opened" }),
    ]);
    expect(b.posted).toEqual([
      expect.objectContaining({ instance_id: B.id, event: "window.opened" }),
    ]);
  });

  it("invalidates the instance on unmount and drops late replies", async () => {
    let release: (value: unknown) => void = () => {};
    const slow: PluginSurfaceRequestHandler = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const view = render(host(A, slow));
    const a = attachFrame(view.container, A.id);
    expect(isPluginSurfaceLive(A.id, A.nonce)).toBe(true);
    expect(isPluginSurfaceLive(A.id, "forged")).toBe(false);

    await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    view.unmount();
    expect(isPluginSurfaceLive(A.id)).toBe(false);

    await act(async () => {
      release({ late: true });
    });
    expect(a.posted).toHaveLength(0);
  });

  it("replaces the iframe and session when the instance changes", async () => {
    const handler = vi.fn(echoHandler);
    const view = render(host(A, handler));
    const a = attachFrame(view.container, A.id);
    view.rerender(host(B, handler));
    expect(isPluginSurfaceLive(A.id)).toBe(false);
    expect(isPluginSurfaceLive(B.id, B.nonce)).toBe(true);
    // 旧 instance 的报文不再被受理。
    await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect(handler).not.toHaveBeenCalled();
    expect(
      view.container.querySelector(`iframe[data-plugin-surface-instance="${A.id}"]`),
    ).toBeNull();
  });

  it("routes window.* and profile.set_status to INVALID_REQUEST by default", async () => {
    const handler = vi.fn(echoHandler);
    const view = render(host(A, handler));
    const a = attachFrame(view.container, A.id);
    for (const method of [
      PLUGIN_WORKSPACE_METHOD.WINDOW_OPEN,
      PLUGIN_WORKSPACE_METHOD.WINDOW_CAPABILITIES,
      PLUGIN_WORKSPACE_METHOD.WINDOW_START_DRAG,
      PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS,
    ]) {
      const id = await send(a.contentWindow, A, method, { window_id: "float" });
      const reply = await replyTo(a.posted, id);
      expect(reply.ok).toBe(false);
      expect(reply.error?.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("uses the injected router, and the per-surface router wins over it", async () => {
    const installed = vi.fn(async () => ({ from: "installed" }));
    const restore = installPluginSurfaceMethodRouter(installed);
    try {
      const view = render(
        <div>
          {host(A, echoHandler)}
          {host(B, echoHandler, { methodRouter: async () => ({ from: "prop" }) })}
        </div>,
      );
      const a = attachFrame(view.container, A.id);
      const b = attachFrame(view.container, B.id);
      const viaInstalled = await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.WINDOW_OPEN);
      expect((await replyTo(a.posted, viaInstalled)).result).toEqual({ from: "installed" });
      expect(installed).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ instanceId: A.id, surfaceKind: "workspace" }),
        }),
      );
      const viaProp = await send(b.contentWindow, B, PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS);
      expect((await replyTo(b.posted, viaProp)).result).toEqual({ from: "prop" });
    } finally {
      restore();
    }
  });

  it("passes initialContext through bridge.ready", async () => {
    const view = render(host(A, echoHandler, { initialContext: { file: "a.md" } }));
    const a = attachFrame(view.container, A.id);
    const id = await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect((await replyTo(a.posted, id)).result).toMatchObject({
      instance: A.id,
      initial_context: { file: "a.md" },
    });
  });

  it("rejects duplicate request ids", async () => {
    const view = render(host(A, echoHandler));
    const a = attachFrame(view.container, A.id);
    const first = await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    await replyTo(a.posted, first);
    await send(a.contentWindow, A, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY, {}, { request_id: first });
    await waitFor(() => {
      const replies = a.posted.filter((message) => message.request_id === first);
      expect(replies).toHaveLength(2);
      expect(replies[1]).toMatchObject({
        ok: false,
        error: expect.objectContaining({
          code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
        }),
      });
    });
  });
});
