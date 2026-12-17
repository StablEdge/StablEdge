/**
 * 待接的那一条的 key：`<来源>:<原始 id>`（宿主 `issues/pending_item.rs` 的 `pending_key`）。
 * 纯函数，卡片和执行都用；不引 store。
 */
const KEY_SEPARATOR = ":";

/** 需要单独认的两种来源；其余来源的原始 id 都是 intake id。 */
export const PENDING_SOURCE = {
  /** 同事派来、还没接受的（原始 id 是 shareUuid）。 */
  COLLEAGUE_TASK: "colleague_task",
  /** 我派给同事、被拒回来的（原始 id 是任务 id）。 */
  DECLINED_BACK: "declined_back",
} as const;

export interface PendingKey {
  source: string;
  rawId: string;
}

export function splitPendingKey(key: string): PendingKey | null {
  const at = key.indexOf(KEY_SEPARATOR);
  if (at <= 0 || at === key.length - 1) return null;
  return { source: key.slice(0, at), rawId: key.slice(at + 1) };
}
