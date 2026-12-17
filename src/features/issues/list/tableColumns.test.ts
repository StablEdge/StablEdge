import { describe, expect, it } from "vitest";
import { issueRecord } from "../issueTestFixtures";
import { intakeItem } from "../intake/intakeTestFixtures";
import { intakeRow, issueRow } from "./groupRows";
import {
  ISSUE_TABLE_COLUMNS,
  ISSUE_TABLE_COLUMN_DEFS,
  ISSUE_TABLE_COLUMN_KEYS,
  issueColumnClass,
  rowUpdatedAt,
} from "./tableColumns";

describe("待办表格列定义", () => {
  it("列顺序：类型紧跟标题；用「更新时间」不用「发起时间」；原有列一个不少", () => {
    expect(ISSUE_TABLE_COLUMN_KEYS).toEqual([
      "priority",
      "status",
      "title",
      "type",
      "assignee",
      "updated",
      "due",
    ]);
    const keys: readonly string[] = ISSUE_TABLE_COLUMN_KEYS;
    expect(keys.indexOf("type")).toBe(keys.indexOf("title") + 1);
    expect(keys).not.toContain("created");
    expect(ISSUE_TABLE_COLUMNS.map((column) => column.key)).toEqual([...ISSUE_TABLE_COLUMN_KEYS]);
    const labels = ISSUE_TABLE_COLUMNS.map((column) => column.labelKey);
    expect(labels).not.toContain("issues.column.created");
  });

  it("只有标题列占满剩余，其余列都定宽；时间列右对齐", () => {
    for (const column of ISSUE_TABLE_COLUMNS) {
      if (column.key === "title") expect(column.layout.grow).toBe(true);
      else expect(column.layout.width).toMatch(/^w-/);
    }
    expect(issueColumnClass("updated")).toContain("text-right");
    expect(issueColumnClass("due")).toContain(ISSUE_TABLE_COLUMN_DEFS.due.layout.width);
    expect(issueColumnClass("title", "flex")).toContain("flex-1");
  });
});

describe("rowUpdatedAt", () => {
  it("有 updatedAt 用 updatedAt", () => {
    expect(rowUpdatedAt(issueRow(issueRecord({ createdAt: 10, updatedAt: 99 })))).toBe(99);
    expect(rowUpdatedAt(intakeRow(intakeItem({ createdAt: 10, updatedAt: 50 })))).toBe(50);
  });

  it("updatedAt 缺省 / 为空 / 为 0 时回退到创建时间", () => {
    expect(rowUpdatedAt({ createdAt: 10 })).toBe(10);
    expect(rowUpdatedAt({ createdAt: 10, updatedAt: null })).toBe(10);
    expect(rowUpdatedAt({ createdAt: 10, updatedAt: 0 })).toBe(10);
  });
});
