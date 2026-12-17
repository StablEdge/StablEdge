import { describe, expect, it } from "vitest";
import type { McpServerStatus } from "../../../generated/commands";
import { summary } from "./__fixtures__/mcpFixtures";
import { isMcpServerAvailable } from "./mcpAvailability";

const STATUS_CASES: readonly (readonly [McpServerStatus, boolean])[] = [
  ["disabled", false],
  ["untrusted", false],
  ["policy_blocked", false],
  ["config_invalid", false],
  ["idle", true],
  ["starting", true],
  ["ready", true],
  ["backoff", true],
  ["faulted", true],
  ["needs_auth", false],
];

describe("isMcpServerAvailable", () => {
  it.each(STATUS_CASES)("状态 %s → %s", (status, expected) => {
    expect(isMcpServerAvailable(summary({ status, toolCount: 2, newToolCount: 0 }))).toBe(expected);
  });

  it("工具数边界：0 个工具不可用", () => {
    expect(isMcpServerAvailable(summary({ toolCount: 0, newToolCount: 0 }))).toBe(false);
  });

  it("工具数边界：全是待确认的新工具时不可用", () => {
    expect(isMcpServerAvailable(summary({ toolCount: 3, newToolCount: 3 }))).toBe(false);
  });

  it("工具数边界：去掉新工具后还剩 1 个就可用；已变更的仍算", () => {
    expect(isMcpServerAvailable(summary({ toolCount: 3, newToolCount: 2 }))).toBe(true);
    expect(
      isMcpServerAvailable(summary({ toolCount: 1, newToolCount: 0, changedToolCount: 1 })),
    ).toBe(true);
  });

  it("不可用状态即使工具充足也不列出", () => {
    expect(isMcpServerAvailable(summary({ status: "untrusted", toolCount: 9 }))).toBe(false);
  });
});
