import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearAccountMenuContributions,
  listAccountMenuContributions,
  registerAccountMenuContribution,
  unregisterAccountMenuContribution,
} from "./accountMenuContributions";
import { ACCOUNT_MENU_CONTRIBUTION_LIMIT } from "./constants";

afterEach(() => {
  clearAccountMenuContributions();
});

describe("accountMenuContributions", () => {
  it("注册后可列出，重复 id 被拒绝", () => {
    expect(
      registerAccountMenuContribution({
        id: "demo",
        label: "Demo",
        onSelect: vi.fn(),
      }),
    ).toBe(true);
    expect(
      registerAccountMenuContribution({
        id: "demo",
        label: "Again",
        onSelect: vi.fn(),
      }),
    ).toBe(false);
    const contributions = listAccountMenuContributions();
    expect(contributions).toHaveLength(1);
    expect(Object.isFrozen(contributions)).toBe(true);
  });

  it("超出上限后拒绝写入", () => {
    for (let i = 0; i < ACCOUNT_MENU_CONTRIBUTION_LIMIT; i += 1) {
      expect(
        registerAccountMenuContribution({
          id: `item-${i}`,
          label: `Item ${i}`,
          onSelect: vi.fn(),
        }),
      ).toBe(true);
    }
    expect(
      registerAccountMenuContribution({
        id: "overflow",
        label: "Overflow",
        onSelect: vi.fn(),
      }),
    ).toBe(false);
    expect(listAccountMenuContributions()).toHaveLength(ACCOUNT_MENU_CONTRIBUTION_LIMIT);
  });

  it("可按 id 注销", () => {
    registerAccountMenuContribution({
      id: "x",
      label: "X",
      onSelect: vi.fn(),
    });
    expect(unregisterAccountMenuContribution("x")).toBe(true);
    expect(listAccountMenuContributions()).toHaveLength(0);
  });
});
