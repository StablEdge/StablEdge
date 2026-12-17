import { describe, expect, it } from "vitest";
import { KNOWN_CLI_ERROR_CODES } from "../cli/constantsErrors";
import { LOCAL_ABILITY_MODE_BLOCKED, NO_SETTINGS_LINK_CODES } from "./constantsErrors";
import { parseMcpToolError } from "./mcpView";
import { resolveMcpError } from "./chat/mcpToolCardView";

const OUTPUT = `Error: ${LOCAL_ABILITY_MODE_BLOCKED}: 当前会话模式不能使用 MCP 工具 mcp__fs__read（只在 Agent Lite / Complex 模式下可用），未执行。`;

describe("LOCAL_ABILITY_MODE_BLOCKED", () => {
  it("MCP 工具卡认得会话模式拦截：按已登记码显示失败原因，不给「去设置」", () => {
    const error = parseMcpToolError(OUTPUT);
    expect(error?.code).toBe(LOCAL_ABILITY_MODE_BLOCKED);
    expect(error?.known).toBe(LOCAL_ABILITY_MODE_BLOCKED);
    expect(error?.detail).toContain("mcp__fs__read");
    expect(resolveMcpError(OUTPUT, null)?.known).toBe(LOCAL_ABILITY_MODE_BLOCKED);
    expect(NO_SETTINGS_LINK_CODES.has(LOCAL_ABILITY_MODE_BLOCKED)).toBe(true);
  });

  it("CLI 侧也登记为有专属文案的码；其它非 LOCAL_MCP_ 码仍不认", () => {
    expect(KNOWN_CLI_ERROR_CODES.has(LOCAL_ABILITY_MODE_BLOCKED)).toBe(true);
    expect(parseMcpToolError("Error: LOCAL_CLI_INSTALL_FAILED: x")).toBeNull();
  });
});
