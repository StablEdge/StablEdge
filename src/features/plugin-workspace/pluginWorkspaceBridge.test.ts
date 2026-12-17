import { describe, expect, it } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import {
  MAX_PLUGIN_BRIDGE_MESSAGE_BYTES,
  MAX_PLUGIN_HOST_SERVICE_MESSAGE_BYTES,
} from "./bridgeConstants";
import {
  BRIDGE_MALFORMED_REASON,
  BRIDGE_PARSE_STATUS,
  isTrustedPluginBridgeMessage,
  parsePluginBridgeEnvelope,
  parsePluginBridgeMessage,
} from "./bridgeValidation";

const valid = {
  protocol_version: "1.0",
  instance_id: "instance-1",
  nonce: "nonce-1",
  request_id: "request-1",
  method: "bridge.ready",
  params: {},
};

const identity = {
  protocol_version: valid.protocol_version,
  instance_id: valid.instance_id,
  nonce: valid.nonce,
  request_id: valid.request_id,
};

function malformed(reason: string) {
  return { status: BRIDGE_PARSE_STATUS.MALFORMED, identity, reason };
}

describe("Plugin Workspace bridge boundary", () => {
  it("exposes context publishing without agent request streams", () => {
    expect(PLUGIN_WORKSPACE_METHOD.CONTEXT_PUBLISH).toBe("context.publish");
    expect(PLUGIN_WORKSPACE_METHOD.FILES_EXPORT_BLOB).toBe("files.export_blob");
    expect(PLUGIN_WORKSPACE_METHOD.FILES_OPEN_FILE).toBe("files.open_file");
    expect(Object.values(PLUGIN_WORKSPACE_METHOD)).not.toContain("agent.request");
    expect(Object.values(PLUGIN_WORKSPACE_METHOD)).not.toContain("agent.subscribe");
    expect(Object.values(PLUGIN_WORKSPACE_METHOD)).not.toContain("files.select_directory");
    expect(Object.values(PLUGIN_WORKSPACE_EVENT)).toEqual(
      expect.not.arrayContaining([
        "agent.started",
        "agent.delta",
        "agent.completed",
        "agent.failed",
        "host.context",
      ]),
    );
    expect(Object.values(PLUGIN_WORKSPACE_ERROR)).not.toContain(
      "PLUGIN_WORKSPACE_AGENT_REQUEST_FAILED",
    );
  });

  it("accepts only the exact iframe source, instance and nonce", () => {
    const frame = {} as Window;
    const envelope = parsePluginBridgeEnvelope(valid);
    expect(
      isTrustedPluginBridgeMessage(
        frame,
        frame,
        envelope,
        { instance_id: "instance-1", nonce: "nonce-1" },
        "1.0",
      ),
    ).toBe(true);
    expect(
      isTrustedPluginBridgeMessage(
        {} as Window,
        frame,
        envelope,
        { instance_id: "instance-1", nonce: "nonce-1" },
        "1.0",
      ),
    ).toBe(false);
    expect(
      isTrustedPluginBridgeMessage(
        frame,
        frame,
        envelope,
        { instance_id: "instance-1", nonce: "forged" },
        "1.0",
      ),
    ).toBe(false);
  });

  it("rejects malformed and oversized payloads", () => {
    expect(parsePluginBridgeEnvelope({ ...valid, params: [] })).toBeNull();
    expect(parsePluginBridgeEnvelope({ ...valid, method: "x" })).toBeNull();
    expect(
      parsePluginBridgeEnvelope({
        ...valid,
        params: { value: "x".repeat(1024 * 1024) },
      }),
    ).toBeNull();
    expect(
      parsePluginBridgeEnvelope({
        ...valid,
        method: PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE,
        params: { value: "x".repeat(2 * 1024 * 1024) },
      }),
    ).not.toBeNull();
  });

  it("reports oversized payloads with their identity and limit", () => {
    const oversized = { ...valid, params: { value: "x".repeat(MAX_PLUGIN_BRIDGE_MESSAGE_BYTES) } };
    expect(parsePluginBridgeMessage(oversized)).toEqual({
      status: BRIDGE_PARSE_STATUS.TOO_LARGE,
      identity,
      limitBytes: MAX_PLUGIN_BRIDGE_MESSAGE_BYTES,
    });
    expect(
      parsePluginBridgeMessage({
        ...valid,
        method: PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE,
        params: { value: "x".repeat(MAX_PLUGIN_HOST_SERVICE_MESSAGE_BYTES) },
      }),
    ).toMatchObject({
      status: BRIDGE_PARSE_STATUS.TOO_LARGE,
      limitBytes: MAX_PLUGIN_HOST_SERVICE_MESSAGE_BYTES,
    });
    // 身份字段不合法的超限报文按畸形处理，不暴露任何可回包的 request_id。
    expect(parsePluginBridgeMessage({ ...oversized, request_id: "short" })).toEqual({
      status: BRIDGE_PARSE_STATUS.INVALID,
    });
    expect(parsePluginBridgeMessage({ ...oversized, nonce: 1 })).toEqual({
      status: BRIDGE_PARSE_STATUS.INVALID,
    });
    expect(parsePluginBridgeMessage(valid)).toEqual({
      status: BRIDGE_PARSE_STATUS.OK,
      envelope: valid,
    });
  });

  it("reports malformed requests with a valid identity so the host can answer them", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(parsePluginBridgeMessage({ ...valid, params: cyclic })).toEqual(
      malformed(BRIDGE_MALFORMED_REASON.UNSERIALIZABLE),
    );
    expect(parsePluginBridgeMessage({ ...valid, params: { count: BigInt(1) } })).toEqual(
      malformed(BRIDGE_MALFORMED_REASON.UNSERIALIZABLE),
    );
    for (const method of [42, undefined, "x", "x".repeat(81)]) {
      expect(parsePluginBridgeMessage({ ...valid, method })).toEqual(
        malformed(BRIDGE_MALFORMED_REASON.INVALID_METHOD),
      );
    }
    for (const params of [[], null, undefined, "text", 7]) {
      expect(parsePluginBridgeMessage({ ...valid, params })).toEqual(
        malformed(BRIDGE_MALFORMED_REASON.INVALID_PARAMS),
      );
    }
  });

  it("keeps malformed requests with an invalid identity silent", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const broken of [
      { ...valid, params: cyclic, request_id: "short" },
      { ...valid, params: cyclic, nonce: 1 },
      { ...valid, method: 42, protocol_version: undefined },
      { ...valid, params: [], instance_id: null },
    ]) {
      expect(parsePluginBridgeMessage(broken)).toEqual({ status: BRIDGE_PARSE_STATUS.INVALID });
    }
  });
});
