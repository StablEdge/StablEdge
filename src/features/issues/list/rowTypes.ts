/**
 * 统一列表各种行共有的字段。单独放一个不依赖任何逻辑模块的文件：`groupRows` 要用问题行、
 * 派任务行的构造函数，那两处又要用这个基础类型，放在 `groupRows` 里会互相导入成环。
 */
import type { IssueListGroupKey } from "./constants";

/**
 * `title / source / groupKey / assigneeKind / dueAt` 与 D1b 的 `issueFilter` 入参同名同形
 *（结构兼容），筛选直接吃这里的行。
 */
export interface IssueListRowBase {
  id: string;
  title: string;
  /** 来源键：任务的 `IssueRecord.source`，待接入的 `IntakeItem.source`（两边同一套取值）。 */
  source: string;
  groupKey: IssueListGroupKey;
  priority: number;
  dueAt: number | null;
  createdAt: number;
  /** 宿主记录的最近更新时间（任务 / 待接入的 `updatedAt`，问题的 `updated_at_ms`）。 */
  updatedAt: number;
  /** 来源原处的链接（给来源标签用）；Agent 来源与手动新建为 null。 */
  sourceLink: string | null;
}
