/**
 * 待办表格的列定义（列顺序、列宽、对齐、表头文案）。表头与每一行都按 `ISSUE_TABLE_COLUMNS`
 * 渲染，改列顺序或列宽只改这里；行、表头、外壳、字样全部用 `shared/ui/dataList`（同 MCP 表格），
 * 这里只放列宽这类布局参数。列（用户 11-05 19:42 拍板 Q226）：标题后紧跟「类型」；时间列用
 * 「更新时间」，发起时间在详情里。`../constants` 已超 150 行，这里不往那边加。
 */
import { dataListCellClass, type DataListCellLayout } from "../../../shared/ui/dataList";

/** 列顺序：优先级 | 状态图标 | 标题（含来源、提示）| 类型 | 负责 | 更新时间 | 截止。 */
export const ISSUE_TABLE_COLUMN_KEYS = [
  "priority",
  "status",
  "title",
  "type",
  "assignee",
  "updated",
  "due",
] as const;
export type IssueTableColumnKey = (typeof ISSUE_TABLE_COLUMN_KEYS)[number];

export interface IssueTableColumnDef {
  /** 列宽 / 占满剩余 / 对齐；表头与行里同一列共用。 */
  layout: DataListCellLayout;
  /** 表头文案的 i18n key（namespace `pages`）；状态图标列没有列名，为 null。 */
  labelKey: string | null;
}

export interface IssueTableColumn extends IssueTableColumnDef {
  key: IssueTableColumnKey;
}

/** 各列的宽度 / 对齐 / 表头文案；标题列 `grow` 占满剩余宽度。 */
export const ISSUE_TABLE_COLUMN_DEFS: Readonly<Record<IssueTableColumnKey, IssueTableColumnDef>> = {
  priority: { layout: { width: "w-16" }, labelKey: "issues.column.priority" },
  status: { layout: { width: "w-3.5", className: "flex" }, labelKey: null },
  title: { layout: { grow: true }, labelKey: "issues.column.title" },
  type: { layout: { width: "w-20" }, labelKey: "issues.list.column.type" },
  assignee: { layout: { width: "w-28" }, labelKey: "issues.list.column.assignee" },
  updated: { layout: { width: "w-24", align: "end" }, labelKey: "issues.list.column.updated" },
  due: { layout: { width: "w-40", align: "end" }, labelKey: "issues.column.due" },
};

/** 按列顺序展开的列定义：表头与行都遍历它。 */
export const ISSUE_TABLE_COLUMNS: readonly IssueTableColumn[] = ISSUE_TABLE_COLUMN_KEYS.map(
  (key) => ({ key, ...ISSUE_TABLE_COLUMN_DEFS[key] }),
);

/** 宿主时间戳缺省（老数据 / 测试桩）时的占位值：不是有效的更新时间。 */
export const ISSUE_TIME_UNSET = 0;

/** 「更新时间」列显示哪个时间：宿主给了 `updatedAt` 用它，缺省时回退到创建时间。 */
export function rowUpdatedAt(row: { createdAt: number; updatedAt?: number | null }): number {
  const { updatedAt } = row;
  return updatedAt !== undefined && updatedAt !== null && updatedAt > ISSUE_TIME_UNSET
    ? updatedAt
    : row.createdAt;
}

/** 同一列在表头与行里的类名（列宽 + 对齐，加上 dataList 的字样常量）。 */
export function issueColumnClass(key: IssueTableColumnKey, ...extra: string[]): string {
  const { layout } = ISSUE_TABLE_COLUMN_DEFS[key];
  const className = [layout.className, ...extra].filter(Boolean).join(" ");
  return dataListCellClass({ ...layout, className: className || undefined });
}

/**
 * 行内操作浮层的位置与宽度：贴在行右端，盖住更新时间 / 截止两列，平时不占宽度、列严格对齐。
 * 最宽不超过 `max-w-xl`，再宽也留出标题。`pr-1` 加上 `IssueRowActions` 自带的 `pr-3`，与行的
 * `px-4` 对齐。底色、显隐规则在 dataList 的浮层常量里。
 */
export const ISSUE_TABLE_ACTIONS_OVERLAY_CLASS = "right-0 max-w-xl pl-3 pr-1";
