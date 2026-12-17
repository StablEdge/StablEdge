/**
 * 编辑器里一个文件在各对话改动列表里的「有无 / 版本」签名，供跨对话查找判断要不要重查。
 *
 * 只认这个文件自己的记录：别的文件进出改动列表、别的对话刷新时签名不变，查找就不重发。
 */
import type { EditChange } from "../../../generated/commands";
import { normalizedPendingPath } from "./pendingEditOwnersStore";

/** 每份改动列表（按对象身份）建一次「规范化路径 → 记录」索引，store 每次刷新只为新列表建。 */
const indexes = new WeakMap<readonly EditChange[], Map<string, EditChange>>();

function indexOf(changes: readonly EditChange[]): Map<string, EditChange> {
  let index = indexes.get(changes);
  if (!index) {
    index = new Map(changes.map((change) => [normalizedPendingPath(change.path), change]));
    indexes.set(changes, index);
  }
  return index;
}

function versionOf(change: EditChange): string {
  return [
    change.kind,
    change.added,
    change.removed,
    change.churnAdded,
    change.churnRemoved,
    change.binary,
  ].join(":");
}

/** `path` 在 `changesByThread` 里各对话的记录拼成的签名；哪个对话都没有时为空串。 */
export function pendingPathSignal(
  changesByThread: Readonly<Record<string, readonly EditChange[]>>,
  path: string,
): string {
  const wanted = normalizedPendingPath(path);
  const parts: string[] = [];
  for (const [threadId, changes] of Object.entries(changesByThread)) {
    const hit = indexOf(changes).get(wanted);
    if (hit) parts.push(`${threadId}=${versionOf(hit)}`);
  }
  return parts.sort().join("|");
}
