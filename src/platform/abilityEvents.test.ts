import { describe, expect, it, vi } from "vitest";
import { HOST_EVENT } from "../generated/ipc_constants";

// codegen 之前生成常量里还没有 CLI / Skill 安装进度事件：按契约值补上；生成后同名同值，显式键放在展开之后避免 TS2783。
vi.mock("../generated/ipc_constants", async (importOriginal) => {
  const original = await importOriginal<typeof import("../generated/ipc_constants")>();
  return {
    ...original,
    HOST_EVENT: {
      ...original.HOST_EVENT,
      CLI_CATALOG_CHANGED: "cli_catalog_changed",
      CLI_AUTH_CHANGED: "cli_auth_changed",
      SKILL_INSTALL_PROGRESS: "skill_install_progress",
    },
  };
});
import { ABILITY_HOST_EVENT } from "./abilityEvents";
import { EVENT } from "./events";

/** 拆分前 events.ts 里直接登记的 MCP 键，拆分后必须原样保留。 */
const EXPECTED_MCP_KEYS = ["MCP_CATALOG_CHANGED", "MCP_POLICY_CHANGED", "MCP_SERVER_STATUS"];

describe("abilityEvents", () => {
  it("EVENT.HOST 里 MCP 键的集合与拆分前一致", () => {
    const actual = Object.keys(EVENT.HOST)
      .filter((key) => key.startsWith("MCP_"))
      .sort();
    expect(actual).toEqual(EXPECTED_MCP_KEYS);
  });

  it("MCP 事件值仍取自生成常量", () => {
    expect(EVENT.HOST.MCP_SERVER_STATUS).toBe(HOST_EVENT.MCP_SERVER_STATUS);
    expect(EVENT.HOST.MCP_CATALOG_CHANGED).toBe(HOST_EVENT.MCP_CATALOG_CHANGED);
    expect(EVENT.HOST.MCP_POLICY_CHANGED).toBe(HOST_EVENT.MCP_POLICY_CHANGED);
    expect(EVENT.HOST.MCP_CATALOG_CHANGED).toBe("mcp_catalog_changed");
  });

  it("CLI 目录事件并入 EVENT.HOST，值为 cli_catalog_changed", () => {
    expect(EVENT.HOST.CLI_CATALOG_CHANGED).toBe(ABILITY_HOST_EVENT.CLI_CATALOG_CHANGED);
    expect(EVENT.HOST.CLI_CATALOG_CHANGED).toBe("cli_catalog_changed");
  });

  it("推荐目录登录状态事件并入 EVENT.HOST，值为 cli_auth_changed", () => {
    expect(EVENT.HOST.CLI_AUTH_CHANGED).toBe(ABILITY_HOST_EVENT.CLI_AUTH_CHANGED);
    expect(EVENT.HOST.CLI_AUTH_CHANGED).toBe("cli_auth_changed");
  });

  it("Skill 安装进度事件并入 EVENT.HOST，值为 skill_install_progress", () => {
    expect(EVENT.HOST.SKILL_INSTALL_PROGRESS).toBe(ABILITY_HOST_EVENT.SKILL_INSTALL_PROGRESS);
    expect(EVENT.HOST.SKILL_INSTALL_PROGRESS).toBe("skill_install_progress");
  });

  it("能力事件表的每一项都原样出现在 EVENT.HOST 里", () => {
    const host: Record<string, string> = EVENT.HOST;
    for (const [key, value] of Object.entries(ABILITY_HOST_EVENT)) {
      expect(host[key]).toBe(value);
    }
  });
});
