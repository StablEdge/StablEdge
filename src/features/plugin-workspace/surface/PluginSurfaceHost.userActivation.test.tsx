import { render, waitFor } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PLUGIN_WORKSPACE_METHOD } from "../../../generated/pluginWorkspaceProtocol";
import { logger } from "../../../platform/log";
import { USER_ACTIVATED_PARAM } from "./bridgeUserActivation";
import { PLUGIN_SURFACE_KIND } from "./pluginSurfaceConstants";
import { PluginSurfaceHost } from "./PluginSurfaceHost";
import type { PluginSurfaceRequestHandler } from "./pluginSurfaceTypes";

vi.mock("../../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({}),
}));

const VERSION = "1.0";
const INSTANCE = "instance-activation";
const NONCE = "nonce-activation";
const USER_ACTIVATION_KEY = "userActivation";

type Posted = Array<Record<string, unknown>>;

function mount(handler: PluginSurfaceRequestHandler) {
  const view = render(
    <PluginSurfaceHost
      pluginId="com.example.activation"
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
  return { posted, contentWindow };
}

let sequence = 0;
/** 以插件 iframe 身份发一条 `ui.open_external`；`activation` 给出时挂到消息事件上。 */
async function sendOpenExternal(source: object, activation?: { isActive: boolean }) {
  sequence += 1;
  const requestId = `activation-${sequence}`;
  const event = new MessageEvent("message", {
    source: source as MessageEventSource,
    data: {
      protocol_version: VERSION,
      instance_id: INSTANCE,
      nonce: NONCE,
      request_id: requestId,
      method: PLUGIN_WORKSPACE_METHOD.UI_OPEN_EXTERNAL,
      params: { url: "https://example.com/", [USER_ACTIVATED_PARAM]: true },
    },
  });
  if (activation) {
    Object.defineProperty(event, USER_ACTIVATION_KEY, { configurable: true, value: activation });
  }
  await act(async () => {
    window.dispatchEvent(event);
  });
  return requestId;
}

async function replyTo(posted: Posted, requestId: string) {
  return waitFor(() => {
    const reply = posted.find((message) => message.request_id === requestId);
    if (!reply) throw new Error(`no reply for ${requestId}`);
    return reply;
  });
}

const echoHandler: PluginSurfaceRequestHandler = async ({ envelope }) => ({
  user_activated: envelope.params[USER_ACTIVATED_PARAM],
});

describe("PluginSurfaceHost user activation", () => {
  // jsdom 的消息事件没有 userActivation：装一个返回 null 的原型属性，模拟 Chromium 内核
  // （发送方不带 includeUserActivation 时为 null）。
  let original: PropertyDescriptor | undefined;
  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(MessageEvent.prototype, USER_ACTIVATION_KEY);
    Object.defineProperty(MessageEvent.prototype, USER_ACTIVATION_KEY, {
      configurable: true,
      get: () => null,
    });
    vi.spyOn(logger, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    if (original) Object.defineProperty(MessageEvent.prototype, USER_ACTIVATION_KEY, original);
    else Reflect.deleteProperty(MessageEvent.prototype, USER_ACTIVATION_KEY);
    vi.restoreAllMocks();
  });

  it("hands user_activated: false to the handler when the event has no activation", async () => {
    const handler = vi.fn(echoHandler);
    const { posted, contentWindow } = mount(handler);
    const id = await sendOpenExternal(contentWindow);
    const reply = await replyTo(posted, id);
    expect(reply).toMatchObject({ ok: true, result: { user_activated: false } });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0].envelope.params[USER_ACTIVATED_PARAM]).toBe(false);
  });

  it("keeps user_activated: true when the browser confirms the click in the iframe", async () => {
    const handler = vi.fn(echoHandler);
    const { posted, contentWindow } = mount(handler);
    const id = await sendOpenExternal(contentWindow, { isActive: true });
    const reply = await replyTo(posted, id);
    expect(reply).toMatchObject({ ok: true, result: { user_activated: true } });
    expect(handler.mock.calls[0][0].envelope.params[USER_ACTIVATED_PARAM]).toBe(true);
  });
});
