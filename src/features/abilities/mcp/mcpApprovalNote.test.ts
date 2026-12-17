import { describe, expect, it } from "vitest";
import type { McpRuleView, McpToolView } from "../../../generated/commands";
import { APPROVAL_NOTE, approvalNoteOf } from "./mcpApprovalNote";
import { toolHintTag } from "./mcpMayModify";

const tool = (
  name: string,
  approvalState: string,
  annotations: Record<string, boolean> = {},
): McpToolView => ({
  name,
  canonicalName: `mcp__blender__${name}`,
  title: null,
  description: null,
  annotations,
  state: "accepted",
  approvalState,
  enabled: true,
  previous: null,
  current: {},
});

const rule = (pattern: string, extra: Partial<McpRuleView> = {}): McpRuleView => ({
  id: pattern,
  serverId: "srv-b",
  serverName: "blender",
  pattern,
  kind: "allow",
  paused: false,
  createdAtMs: 1,
  ...extra,
});

describe("工具页审批状态后的说明（设计稿 ⑤）", () => {
  it("工具级规则放行的写「工具规则」", () => {
    const rules = [rule("mcp__blender__get_scene_info")];
    expect(approvalNoteOf(tool("get_scene_info", "always"), rules, "srv-b")).toBe(
      APPROVAL_NOTE.TOOL_RULE,
    );
  });

  it("服务器级规则放行全部工具（含未声明只读的）：写「来自服务器级始终允许」", () => {
    const rules = [rule("mcp__blender__*")];
    expect(approvalNoteOf(tool("look", "always"), rules, "srv-b")).toBe(APPROVAL_NOTE.SERVER_RULE);
    const destructive = tool("wipe", "always", { destructiveHint: true });
    expect(approvalNoteOf(destructive, rules, "srv-b")).toBe(APPROVAL_NOTE.SERVER_RULE);
    expect(approvalNoteOf(tool("look", "ask"), rules, "srv-b")).toBeNull();
    const both = [...rules, rule("mcp__blender__look")];
    expect(approvalNoteOf(tool("look", "always"), both, "srv-b")).toBe(APPROVAL_NOTE.TOOL_RULE);
  });

  it("别的服务器、暂停的、拒绝规则都不算", () => {
    const rules = [
      rule("mcp__blender__*", { serverId: "other" }),
      rule("mcp__blender__look", { paused: true }),
      rule("mcp__blender__*", { kind: "deny" }),
    ];
    expect(approvalNoteOf(tool("look", "ask"), rules, "srv-b")).toBeNull();
    expect(approvalNoteOf(tool("look", "always"), rules, "srv-b")).toBeNull();
  });

  it("注解标注：只读 / 只新增 / 会改动 / 未声明", () => {
    expect(toolHintTag({ readOnlyHint: true })).toBe("readOnly");
    expect(toolHintTag({ destructiveHint: false })).toBe("additive");
    expect(toolHintTag({ destructiveHint: true })).toBe("destructive");
    expect(toolHintTag({})).toBe("undeclared");
    expect(toolHintTag(null)).toBe("undeclared");
  });
});
