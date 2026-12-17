/**
 * 知识库树的同级顺序。`op=tree` 已按后端规则排好（Storage API §5.1：`sort_order` 升序、`null` 在后，
 * 其后目录在前、名称按 Unicode 码点、`uuid` 兜底），前端直接沿用它的顺序，不再按名称重排。
 * 列表接口（`GET /storage/objects`）不带顺序，只用来取 capabilities 等字段。
 */
import type { StorageObject } from "../../../api/storageApi";
import { getKnowledgeTree } from "../../../api/storageDocumentsApi";
import { logger } from "../../../platform/log";

/** 子节点 uuid → 在 `op=tree` 同级中的位置。 */
export type SiblingOrder = ReadonlyMap<string, number>;

type SortableObject = Pick<StorageObject, "uuid" | "name" | "is_dir">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 按 Unicode 码点比较（与后端一致），不是 UTF-16 码元，也不是拼音或自然排序。 */
export function compareCodePoints(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i].codePointAt(0) ?? 0) - (right[i].codePointAt(0) ?? 0);
    if (diff !== 0) return diff;
  }
  return left.length - right.length;
}

/** 后端规则里 `sort_order` 之后的部分：目录在前、名称码点、uuid 兜底。 */
export function compareSiblingFallback(a: SortableObject, b: SortableObject): number {
  if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
  return compareCodePoints(a.name, b.name) || compareCodePoints(a.uuid, b.uuid);
}

/** 树里有的按树的顺序；树里没有的（树截断或刚创建）排在后面，按兜底规则排。 */
export function orderSiblings<T extends SortableObject>(
  items: readonly T[],
  order: SiblingOrder,
): T[] {
  return [...items].sort((a, b) => {
    const left = order.get(a.uuid);
    const right = order.get(b.uuid);
    if (left !== undefined && right !== undefined) return left - right;
    if (left !== undefined) return -1;
    if (right !== undefined) return 1;
    return compareSiblingFallback(a, b);
  });
}

/** 从 `op=tree` 响应里取根节点直接子节点的顺序；形状不对时返回空表。 */
export function siblingOrderFromTree(tree: unknown): SiblingOrder {
  const order = new Map<string, number>();
  if (!isRecord(tree) || !Array.isArray(tree.items)) return order;
  const root: unknown = tree.items[0];
  if (!isRecord(root) || !Array.isArray(root.children)) return order;
  root.children.forEach((child: unknown) => {
    if (isRecord(child) && typeof child.object_uuid === "string") {
      order.set(child.object_uuid, order.size);
    }
  });
  return order;
}

/** 取某个目录下直接子节点的顺序。失败时退回兜底排序，不影响列表展示。 */
export async function loadSiblingOrder(parentUuid: string): Promise<SiblingOrder> {
  try {
    return siblingOrderFromTree(await getKnowledgeTree(parentUuid));
  } catch (error) {
    logger.warn(`[TextKb] load sibling order failed: ${String(error)}`);
    return new Map();
  }
}
