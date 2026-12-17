/**
 * 详情里的待办上云附加信息（Q242 / Q261，宿主 `IssueDetail.todo`，可选）。
 *
 * 本分支没有重新生成 `src/generated`：先按 unknown 读、类型守卫缩窄；跑过
 * `npm run codegen:commands` 后可直接用生成的 `IssueTodoInfo`。
 */
import type { IssueDetail } from "../../generated/commands";

export interface IssueTodoInfoLocal {
  deleted: boolean;
  private: boolean;
  unsynced: boolean;
  deletable: boolean;
  /** 能否恢复：接收方在途的派任务不能删、但删了的照样能恢复，所以与 `deletable` 分开。 */
  restorable: boolean;
  /** 同事派任务还没结束、挡住删除的一方（Q291）：删除按钮置灰并按它提示；能删或旧宿主为 `null`。 */
  deleteBlock: TodoDeleteBlock | null;
  /** 被撤回的派任务（Q242 ②，宿主下发）；旧宿主不带时为 `false`。 */
  revoked: boolean;
  /** 执行区只读（钩子来源或由其他设备执行）：隐藏回复、结束、停止；旧宿主不带时为 `false`。 */
  readOnly: boolean;
}

export const TODO_DELETE_BLOCKS = ["assignee", "assigner"] as const;
export type TodoDeleteBlock = (typeof TODO_DELETE_BLOCKS)[number];

function isDeleteBlock(value: unknown): value is TodoDeleteBlock {
  return TODO_DELETE_BLOCKS.some((block) => block === value);
}

const FLAGS = ["deleted", "private", "unsynced", "deletable"] as const;

type RequiredTodoFlags = Pick<IssueTodoInfoLocal, (typeof FLAGS)[number]>;

function hasTodoFlags(value: unknown): value is RequiredTodoFlags & Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return FLAGS.every((flag) => typeof record[flag] === "boolean");
}

/**
 * 旧宿主不带时返回 `null`（界面不显示删除 / 恢复与未同步标记）。
 * `restorable` 是后加的：不带时按 `deletable` 处理（与旧宿主行为一致）。
 */
export function todoInfoOf(detail: IssueDetail): IssueTodoInfoLocal | null {
  const raw: unknown = (detail as IssueDetail & { todo?: unknown }).todo;
  if (!hasTodoFlags(raw)) return null;
  const { deleted, private: isPrivate, unsynced, deletable } = raw;
  const restorable = typeof raw.restorable === "boolean" ? raw.restorable : deletable;
  const deleteBlock = isDeleteBlock(raw.deleteBlock) ? raw.deleteBlock : null;
  const revoked = raw.revoked === true;
  const readOnly = raw.readOnly === true;
  return {
    deleted,
    private: isPrivate,
    unsynced,
    deletable,
    restorable,
    deleteBlock,
    revoked,
    readOnly,
  };
}
