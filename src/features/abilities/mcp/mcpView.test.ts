import { describe, expect, it } from "vitest";
import { summary } from "./__fixtures__/mcpFixtures";
import {
  groupServers,
  jsonDiffers,
  parseMcpToolError,
  parseMcpToolName,
  toolAnnotationFlags,
} from "./mcpView";
import { parseMcpApproval } from "./chat/mcpApprovalPayload";
import { mcpEditsSurviveDeny } from "./chat/mcpEdits";

describe("groupServers", () => {
  it("按组织 / 项目 / 我的排序分组，未知作用域归入我的，组内按名字排", () => {
    const groups = groupServers([
      summary({ id: "b", name: "b", scope: "account" }),
      summary({ id: "m", name: "m", scope: "managed" }),
      summary({ id: "a", name: "a", scope: "weird" }),
    ]);
    expect(groups.map((g) => g.scope)).toEqual(["managed", "account"]);
    expect(groups[1].servers.map((s) => s.name)).toEqual(["a", "b"]);
  });
});

describe("toolAnnotationFlags", () => {
  it("只取值为 true 的已登记注解，MCP 原名换成契约名", () => {
    expect(
      toolAnnotationFlags({ readOnlyHint: true, destructiveHint: false, open_world: true, x: 1 }),
    ).toEqual(["read_only", "open_world"]);
    expect(toolAnnotationFlags(null)).toEqual([]);
  });
});

describe("parseMcpToolName", () => {
  it("拆出服务器与工具，工具名里可以再带分隔符", () => {
    expect(parseMcpToolName("mcp__github__create__issue")).toEqual({
      server: "github",
      tool: "create__issue",
    });
    expect(parseMcpToolName("mcp____x")).toBeNull();
    expect(parseMcpToolName("mcp__fs__")).toBeNull();
    expect(parseMcpToolName("text_file")).toBeNull();
  });
});

describe("parseMcpToolError", () => {
  it("识别已登记 / 未登记的 LOCAL_MCP_ 错误码", () => {
    expect(parseMcpToolError("Error: LOCAL_MCP_TOOL_TIMEOUT: 超过 60 秒")).toEqual({
      code: "LOCAL_MCP_TOOL_TIMEOUT",
      known: "LOCAL_MCP_TOOL_TIMEOUT",
      detail: "超过 60 秒",
    });
    expect(parseMcpToolError("Error: LOCAL_MCP_NEW_THING: x")?.known).toBeNull();
    expect(parseMcpToolError("<mcp-result>ok</mcp-result>")).toBeNull();
    expect(parseMcpToolError(undefined)).toBeNull();
  });
});

describe("jsonDiffers", () => {
  it("键序不同不算变化", () => {
    expect(jsonDiffers({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(false);
    expect(jsonDiffers({ a: 1 }, { a: 2 })).toBe(true);
  });
});

describe("parseMcpApproval", () => {
  it("缺服务器或工具时不当作 MCP 卡", () => {
    expect(parseMcpApproval({ server: "fs" })).toBeNull();
    expect(parseMcpApproval("x")).toBeNull();
  });

  it("choices 按展示顺序排好，拒绝始终在；未知选项与注解丢弃", () => {
    const payload = parseMcpApproval({
      server: "fs",
      tool: "read",
      choices: ["deny", "always_server", "once", "bogus"],
      annotations: { read_only: true, destructive: false, readOnlyHint: true },
    });
    expect(payload?.choices).toEqual(["once", "always_server", "deny"]);
    expect(payload?.annotations).toEqual({ read_only: true, destructive: false });
    expect(payload?.annotationsSelfReported).toBe(true);
    expect(parseMcpApproval({ server: "fs", tool: "read", choices: [] })?.choices).toEqual([
      "deny",
    ]);
  });
});

describe("mcpEditsSurviveDeny", () => {
  it("只有带 mcp_decision 的改动在拒绝时也回传", () => {
    expect(mcpEditsSurviveDeny({ mcp_decision: "deny" })).toBe(true);
    expect(mcpEditsSurviveDeny({ model: "x" })).toBe(false);
    expect(mcpEditsSurviveDeny(undefined)).toBe(false);
  });
});
