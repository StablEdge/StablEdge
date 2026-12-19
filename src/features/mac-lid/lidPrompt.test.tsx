import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { UNSUPPORTED_LID_AWAKE_STATUS, type LidAwakeStatus } from "../../platform/lidAwake";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { lidApprovalPending, lidPromptDue, PREF_KEY_MAC_LID_PROMPT_SETTLED } from "./constants";
import { useLidAwake } from "./useLidAwake";

vi.mock("../../platform/lidAwake", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/lidAwake")>();
  return {
    ...actual,
    uninstallLidAwake: vi.fn(() => Promise.resolve(actual.UNSUPPORTED_LID_AWAKE_STATUS)),
  };
});

const off: LidAwakeStatus = {
  ...UNSUPPORTED_LID_AWAKE_STATUS,
  supported: true,
  unsupportedReason: null,
  helper: "not_registered",
  state: "off",
  config: { enabled: false, batteryThreshold: 20, thermalGuard: true },
};
const pending: LidAwakeStatus = {
  ...off,
  helper: "requires_approval",
  state: "needs_approval",
  config: { ...off.config, enabled: true },
};
const active: LidAwakeStatus = { ...pending, helper: "enabled", state: "active" };

/** 保护清单 §47：登录后单独弹合盖那一步的条件（用户 11-17 定方案 A）。 */
describe("lidPromptDue / lidApprovalPending", () => {
  it("没开或开了但还没被允许时该弹；已生效 / 不支持 / 还在读时不弹", () => {
    expect(lidPromptDue(off)).toBe(true);
    expect(lidPromptDue(pending)).toBe(true);
    expect(lidPromptDue(active)).toBe(false);
    expect(lidPromptDue(UNSUPPORTED_LID_AWAKE_STATUS)).toBe(false);
    expect(lidPromptDue(null)).toBeNull();
  });

  it("只有开关已开且等待允许才算 pending", () => {
    expect(lidApprovalPending(pending)).toBe(true);
    expect(lidApprovalPending(off)).toBe(false);
    expect(lidApprovalPending(active)).toBe(false);
    expect(lidApprovalPending(null)).toBe(false);
  });
});

describe("useLidAwake · 卸载", () => {
  it("卸载助手后清掉「已处理」，下次登录可以再弹合盖那一页", async () => {
    useUiPreferences.setState({ loaded: true, values: { [PREF_KEY_MAC_LID_PROMPT_SETTLED]: "1" } });
    const { result } = renderHook(() => useLidAwake());
    await act(() => result.current.uninstall());
    expect(useUiPreferences.getState().values[PREF_KEY_MAC_LID_PROMPT_SETTLED]).toBe("0");
  });
});
