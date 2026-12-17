import { describe, expect, it } from "vitest";
import schema from "../../../plugin/protocol/v2/workspace-bridge.schema.json";
import registry from "../../../plugin/protocol/v2/workspace-bridge.registry.json";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { PLUGIN_SURFACE_ROUTED_METHOD_PREFIXES } from "./surface/surfaceMethodRouter";

const isReservedSurfaceMethod = (method: string) =>
  PLUGIN_SURFACE_ROUTED_METHOD_PREFIXES.some((prefix) => method.startsWith(prefix));
const WINDOW_HANDLE_MAX_LENGTH = 128;
/** Q459 新增方法的名字前缀：Agent Lite 与账号接口。 */
const AGENT_LITE_METHOD_PREFIXES = ["agent.lite.", "account."] as const;
const AGENT_LITE_METHOD_COUNT = 10;
const isAgentLiteMethod = (method: string) =>
  AGENT_LITE_METHOD_PREFIXES.some((prefix) => method.startsWith(prefix));

describe("workspace bridge files schema", () => {
  it("defines explicit successful files dialog response payloads", () => {
    expect(schema.$defs.filesExportBlobResult).toBeDefined();
    expect(schema.$defs.filesOpenFileResult).toBeDefined();
    expect(schema.$defs.filesExportBlobResponse).toBeDefined();
    expect(schema.$defs.filesOpenFileResponse).toBeDefined();
    expect(schema.$defs.blobId.pattern).toBe("^[0-9a-f]{32}$");
  });

  it("keeps reserved window methods in sync with the generated registry", () => {
    const methods: readonly string[] = schema.$defs.envelope.properties.method.enum;
    const windowMethods = Object.values(PLUGIN_WORKSPACE_METHOD).filter(isReservedSurfaceMethod);
    const registered = registry.methods.filter(isReservedSurfaceMethod);
    expect(registered.length).toBeGreaterThan(0);
    expect([...windowMethods].sort()).toEqual([...registered].sort());
    for (const method of windowMethods) expect(methods).toContain(method);
    const conditioned = JSON.stringify(schema.$defs.envelope.allOf);
    for (const method of windowMethods) expect(conditioned).toContain(`"${method}"`);
    expect(schema.$defs.windowHandle.maxLength).toBe(WINDOW_HANDLE_MAX_LENGTH);
  });

  it("declares the W4 surface messaging method with a conditioned payload", () => {
    const methods: readonly string[] = schema.$defs.envelope.properties.method.enum;
    expect(methods).toContain(PLUGIN_WORKSPACE_METHOD.SURFACE_POST_MESSAGE);
    const conditioned = JSON.stringify(schema.$defs.envelope.allOf);
    expect(conditioned).toContain(`"${PLUGIN_WORKSPACE_METHOD.SURFACE_POST_MESSAGE}"`);
    expect(schema.$defs.surfaceMessageEvent).toBeDefined();
  });

  it("declares every Agent Lite and account method with a conditioned payload (Q459)", () => {
    const methods: readonly string[] = schema.$defs.envelope.properties.method.enum;
    const generated = Object.values(PLUGIN_WORKSPACE_METHOD).filter(isAgentLiteMethod);
    const registered = registry.methods.filter(isAgentLiteMethod);
    expect(registered).toHaveLength(AGENT_LITE_METHOD_COUNT);
    expect([...generated].sort()).toEqual([...registered].sort());
    const conditioned = JSON.stringify(schema.$defs.envelope.allOf);
    for (const method of registered) {
      expect(methods).toContain(method);
      expect(conditioned).toContain(`"${method}"`);
    }
  });

  it("registers the Agent Lite events and error codes (Q459)", () => {
    const events: readonly string[] = registry.events;
    expect(events).toContain(PLUGIN_WORKSPACE_EVENT.AGENT_LITE_RUN);
    expect(events).toContain(PLUGIN_WORKSPACE_EVENT.ACCOUNT_CHANGED);
    const errors: readonly string[] = registry.errors;
    for (const code of [
      PLUGIN_WORKSPACE_ERROR.PLUGIN_AGENT_LITE_THREAD_NOT_FOUND,
      PLUGIN_WORKSPACE_ERROR.PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND,
      PLUGIN_WORKSPACE_ERROR.PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED,
      PLUGIN_WORKSPACE_ERROR.PLUGIN_AGENT_LITE_REJECTED,
      PLUGIN_WORKSPACE_ERROR.PLUGIN_AGENT_LITE_UNAVAILABLE,
    ]) {
      expect(code).toBeDefined();
      expect(errors).toContain(code);
    }
  });
});
