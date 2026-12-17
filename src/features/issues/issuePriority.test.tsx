import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import enUS from "../../i18n/locales/en-US/pages.json";
import zhCN from "../../i18n/locales/zh-CN/pages.json";
import { PRIORITY_GLYPH } from "./constants";
import { PriorityLabel } from "./PriorityLabel";
import { ISSUE_PRIORITY_VALUES, isHighPriority, priorityLabelKey } from "./issuePriority";

const ZH = zhCN as Record<string, string>;
const EN = enUS as Record<string, string>;

describe("优先级映射（存储值 0~3 不变，文案 无/低/中/高）", () => {
  it("0..3 → issues.priority.N，zh-CN 依次为 无/低/中/高", () => {
    expect(ISSUE_PRIORITY_VALUES.map((p) => ZH[priorityLabelKey(p)])).toEqual([
      "无",
      "低",
      "中",
      "高",
    ]);
  });

  it("en-US 依次为 None/Low/Medium/High，列名为优先级", () => {
    expect(ISSUE_PRIORITY_VALUES.map((p) => EN[priorityLabelKey(p)])).toEqual([
      "None",
      "Low",
      "Medium",
      "High",
    ]);
    expect(ZH["issues.column.priority"]).toBe("优先级");
    expect(EN["issues.column.priority"]).toBe("Priority");
  });

  it("图标：0 为横线，1~3 为一至三格信号条，只有 3 是高档", () => {
    expect(PRIORITY_GLYPH[0]).toEqual({ kind: "none" });
    expect(ISSUE_PRIORITY_VALUES.slice(1).map((p) => PRIORITY_GLYPH[p])).toEqual([
      { kind: "bars", filled: 1, high: false },
      { kind: "bars", filled: 2, high: false },
      { kind: "bars", filled: 3, high: true },
    ]);
    expect(ISSUE_PRIORITY_VALUES.map(isHighPriority)).toEqual([false, false, false, true]);
    expect(isHighPriority(99)).toBe(false);
  });

  it("高档文字与填充格用 danger 色，其余用普通色", () => {
    const { container: high } = render(<PriorityLabel priority={3} />);
    expect(high.firstElementChild?.className).toContain("text-danger");
    expect(high.querySelectorAll('rect[data-filled="true"].fill-danger')).toHaveLength(3);
    const { container: mid } = render(<PriorityLabel priority={2} />);
    expect(mid.firstElementChild?.className).not.toContain("text-danger");
    expect(mid.querySelectorAll('rect[data-filled="true"].fill-fg-secondary')).toHaveLength(2);
  });
});
