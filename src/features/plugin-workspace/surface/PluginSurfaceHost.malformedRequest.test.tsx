import { render, waitFor } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { BRIDGE_MALFORMED_REASON } from "../bridgeValidation";
import { PLUGIN_SURFACE_KIND } from "./pluginSurfaceConstants";
import { PluginSurfaceHost } from "./PluginSurfaceHost";
import type { PluginSurfaceRequestHandler } from "./pluginSurfaceTypes";

vi.mock("../../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({}),
}));

const VERSION = "1.0";
const INSTANCE = "instance-malformed";
const NONCE = "nonce-malformed";
const OTHER_INSTANCE = "instance-other";

type Posted = Array<Record<string, unknown>>;

const echoHandler: PluginSurfaceRequestHandler = async ({ envelope }) => ({
  method: envelope.method,
});

function mount(handler: PluginSurfaceRequestHandler) {
  const view = render(
    <PluginSurfaceHost
      pluginId="com.example.malformed"
      workspaceId="main"
      instanceId={INSTANCE}
      surfaceKind={PLUGIN_SURFACE_KIND.WORKSPACE}
      nonce={NONCE}
      url={`http://127.0.0.1:17641/secure/plugin-ui/token-${INSTANCE}/index.html`}
      bridgeVersion={VERSION}
      title={INSTANCE}
      handler={handler}
    />,
  );
  const frame = view.container.querySelector<HTMLIFrameElement>("iframe");
  if (!frame) throw new Error("iframe is not mounted");
  const posted: Posted = [];
  const contentWindow = { postMessage: (message: Record<string, unknown>) => posted.push(message) };
  Object.defineProperty(frame, "contentWindow", { configurable: true, get: () => contentWindow });
  return { view, posted, contentWindow };
}

let sequence = 0;
async function send(source: object, overrides: Record<string, unknown>) {
  sequence += 1;
  const requestId = `malformed-${sequence}`;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: source as MessageEventSource,
        data: {
          protocol_version: VERSION,
          instance_id: INSTANCE,
          nonce: NONCE,
          request_id: requestId,
          method: PLUGIN_WORKSPACE_METHOD.STORAGE_SET,
          params: {},
          ...overrides,
        },
      }),
    );
  });
  return requestId;
}

async function replyTo(posted: Posted, requestId: string) {
  return waitFor(() => {
    const reply = posted.find((message) => message.request_id === requestId);
    if (!reply) throw new Error(`no reply for ${requestId}`);
    return reply as { ok: boolean; error?: { code: string; message: string; retryable: boolean } };
  });
}

function cyclicParams() {
  const params: Record<string, unknown> = {};
  params.self = params;
  return params;
}

describe("PluginSurfaceHost malformed bridge requests", () => {
  it("answers a trusted malformed request with INVALID_REQUEST instead of hanging", async () => {
    const handler = vi.fn(echoHandler);
    const { posted, contentWindow } = mount(handler);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ params: cyclicParams() }, BRIDGE_MALFORMED_REASON.UNSERIALIZABLE],
      [{ params: { count: BigInt(1) } }, BRIDGE_MALFORMED_REASON.UNSERIALIZABLE],
      [{ method: 42 }, BRIDGE_MALFORMED_REASON.INVALID_METHOD],
      [{ method: "x" }, BRIDGE_MALFORMED_REASON.INVALID_METHOD],
      [{ params: [] }, BRIDGE_MALFORMED_REASON.INVALID_PARAMS],
      [{ params: null }, BRIDGE_MALFORMED_REASON.INVALID_PARAMS],
    ];
    for (const [overrides, reason] of cases) {
      const id = await send(contentWindow, overrides);
      const reply = await replyTo(posted, id);
      expect(reply.ok).toBe(false);
      expect(reply.error).toEqual({
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
        message: reason,
        retryable: false,
      });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("passes malformed requests through the request gate", async () => {
    const { posted, contentWindow } = mount(echoHandler);
    const id = await send(contentWindow, { params: [] });
    await replyTo(posted, id);
    await send(contentWindow, { params: [], request_id: id });
    await waitFor(() => {
      const replies = posted.filter((message) => message.request_id === id);
      expect(replies).toHaveLength(2);
      expect(replies[1]).toMatchObject({
        ok: false,
        error: expect.objectContaining({
          code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
        }),
      });
    });
  });

  it("silently drops malformed requests from untrusted sources or with a broken identity", async () => {
    const handler = vi.fn(echoHandler);
    const { posted, contentWindow } = mount(handler);
    const params = cyclicParams();
    const sent = [
      await send({}, { params }),
      await send({}, { method: 42 }),
      await send(contentWindow, { params, nonce: "forged" }),
      await send(contentWindow, { params: [], instance_id: OTHER_INSTANCE }),
      await send(contentWindow, { method: 42, protocol_version: "0.0" }),
      await send(contentWindow, { params, request_id: "short" }),
    ];
    // 之后一条正常请求得到应答，说明前面几条确已处理完且被丢弃。
    const ok = await send(contentWindow, { method: PLUGIN_WORKSPACE_METHOD.BRIDGE_READY });
    expect((await replyTo(posted, ok)).ok).toBe(true);
    expect(posted.filter((message) => message.request_id !== ok)).toHaveLength(0);
    expect(sent).toHaveLength(6);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("does not answer malformed requests after the surface is unmounted", async () => {
    const { view, posted, contentWindow } = mount(echoHandler);
    view.unmount();
    await send(contentWindow, { params: [] });
    expect(posted).toHaveLength(0);
  });
});
