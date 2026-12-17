import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { PLUGIN_WORKSPACE_METHOD } from "../../../generated/pluginWorkspaceProtocol";
import { logger } from "../../../platform/log";
import type { BridgeEnvelope } from "../bridgeValidation";
import {
  createBridgeUserActivation,
  USER_ACTIVATED_PARAM,
  type UserActivationSource,
} from "./bridgeUserActivation";
import { PLUGIN_SURFACE_KIND } from "./pluginSurfaceConstants";

const PLUGIN = "com.example.activation";
const SURFACE = { pluginId: PLUGIN, surfaceKind: PLUGIN_SURFACE_KIND.WORKSPACE };
const OPEN_EXTERNAL = PLUGIN_WORKSPACE_METHOD.UI_OPEN_EXTERNAL;
const LINK = "https://example.com/private-path";

/** 内核支持消息事件上的 userActivation；宿主页面自身状态不该被读到。 */
const SUPPORTED: UserActivationSource = {
  messageEventSupported: () => true,
  hostPageActive: () => {
    throw new Error("host page activation must not be read when the event carries it");
  },
};

function unsupported(hostPageActive: boolean): UserActivationSource {
  return { messageEventSupported: () => false, hostPageActive: () => hostPageActive };
}

function envelope(method: string, params: Record<string, unknown>): BridgeEnvelope {
  return {
    protocol_version: "1.0",
    instance_id: "instance-activation",
    nonce: "nonce-activation",
    request_id: `request-${method}`,
    method,
    params,
  };
}

/** 构造消息事件；`activation` 为 undefined 时不挂这个属性（模拟内核不支持）。 */
function messageEvent(activation?: { isActive: boolean } | null): MessageEvent {
  const event = new MessageEvent("message", { data: null });
  if (activation !== undefined) {
    Object.defineProperty(event, "userActivation", { configurable: true, value: activation });
  }
  return event;
}

function claim(method: string = OPEN_EXTERNAL) {
  return envelope(method, { url: LINK, [USER_ACTIVATED_PARAM]: true });
}

describe("bridge user activation", () => {
  let warn: MockInstance;
  beforeEach(() => {
    warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps true when the plugin claims it and the browser confirms it", () => {
    const verifier = createBridgeUserActivation(SURFACE, SUPPORTED);
    const result = verifier.verify(messageEvent({ isActive: true }), claim());
    expect(result.params[USER_ACTIVATED_PARAM]).toBe(true);
    expect(result.params.url).toBe(LINK);
    expect(warn).not.toHaveBeenCalled();
  });

  it("rewrites a forged claim to false and warns without params or URL", () => {
    const verifier = createBridgeUserActivation(SURFACE, SUPPORTED);
    const result = verifier.verify(messageEvent({ isActive: false }), claim());
    expect(result.params[USER_ACTIVATED_PARAM]).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    const [, fields] = warn.mock.calls[0];
    expect(fields).toEqual({
      plugin_id: PLUGIN,
      method: OPEN_EXTERNAL,
      surface_kind: PLUGIN_SURFACE_KIND.WORKSPACE,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(LINK);
  });

  it("treats a null userActivation (sender skipped the SDK option) as not activated", () => {
    const verifier = createBridgeUserActivation(SURFACE, SUPPORTED);
    const result = verifier.verify(messageEvent(null), claim());
    expect(result.params[USER_ACTIVATED_PARAM]).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("treats a missing userActivation on a supporting engine as not activated", () => {
    const verifier = createBridgeUserActivation(SURFACE, SUPPORTED);
    const result = verifier.verify(messageEvent(), claim());
    expect(result.params[USER_ACTIVATED_PARAM]).toBe(false);
  });

  it("keeps false when the plugin does not claim activation, without warning", () => {
    const verifier = createBridgeUserActivation(SURFACE, SUPPORTED);
    for (const claimed of [false, "true", 1, null]) {
      const input = envelope(OPEN_EXTERNAL, { url: LINK, [USER_ACTIVATED_PARAM]: claimed });
      const result = verifier.verify(messageEvent({ isActive: true }), input);
      expect(result.params[USER_ACTIVATED_PARAM]).toBe(false);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("returns envelopes without the user_activated key untouched", () => {
    const verifier = createBridgeUserActivation(SURFACE, SUPPORTED);
    const input = envelope(PLUGIN_WORKSPACE_METHOD.STORAGE_GET, { key: "k" });
    expect(verifier.verify(messageEvent({ isActive: false }), input)).toBe(input);
    expect(input.params).toEqual({ key: "k" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("falls back to the host page activation when the engine lacks it", () => {
    const active = createBridgeUserActivation(SURFACE, unsupported(true));
    expect(active.verify(messageEvent(), claim()).params[USER_ACTIVATED_PARAM]).toBe(true);
    const inactive = createBridgeUserActivation(SURFACE, unsupported(false));
    expect(inactive.verify(messageEvent(), claim()).params[USER_ACTIVATED_PARAM]).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("warns once per method for repeated forgeries on the same surface", () => {
    const verifier = createBridgeUserActivation(SURFACE, SUPPORTED);
    const forged = messageEvent({ isActive: false });
    verifier.verify(forged, claim());
    verifier.verify(forged, claim());
    expect(warn).toHaveBeenCalledTimes(1);
    verifier.verify(forged, claim(PLUGIN_WORKSPACE_METHOD.WINDOW_FOCUS));
    expect(warn).toHaveBeenCalledTimes(2);
    // 另一个 surface 有自己的记录。
    createBridgeUserActivation(SURFACE, SUPPORTED).verify(forged, claim());
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it("returns a new envelope and never mutates the input", () => {
    const verifier = createBridgeUserActivation(SURFACE, SUPPORTED);
    const input = claim();
    const params = input.params;
    const result = verifier.verify(messageEvent({ isActive: false }), input);
    expect(result).not.toBe(input);
    expect(result.params).not.toBe(params);
    expect(input.params).toBe(params);
    expect(params[USER_ACTIVATED_PARAM]).toBe(true);
    expect(result).toMatchObject({ request_id: input.request_id, method: input.method });
  });
});
