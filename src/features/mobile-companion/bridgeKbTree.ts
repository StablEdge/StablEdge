/**
 * 知识库入口的「可用数目」（docs/手机随行配对方案.md §6.18）：空目录不计入，只有里面（任意深度）
 * 有文件或文档的目录才算。用 `op=tree` 一次取整个入口的对象树，不逐个目录翻页。
 */
import { getKnowledgeTree } from "../../api/storageDocumentsApi";
import type { KnowledgeTreeNode } from "../../api/storageDocumentsTypes";
import { TEXT_KB_CONTAINER_NAME } from "../knowledge-base/text-kb/constants";

/** 文件或文档本身算有内容；目录要子树里有文件或文档。 */
export function hasContent(node: KnowledgeTreeNode): boolean {
  return !node.is_dir || node.children.some(hasContent);
}

/** 子树里文件与文档的个数（文档下挂的文档也算）。 */
export function contentCount(node: KnowledgeTreeNode): number {
  const own = node.is_dir ? 0 : 1;
  return own + node.children.reduce((sum, child) => sum + contentCount(child), 0);
}

export interface EntryTree {
  children: KnowledgeTreeNode[];
  /** 节点超过云端单次上限（2000）被截断，数目只是下限。 */
  truncated: boolean;
}

export async function entryTree(entryUuid: string): Promise<EntryTree> {
  const tree = await getKnowledgeTree(entryUuid);
  const root = tree.items.find((item) => item.folder_uuid === entryUuid) ?? tree.items[0];
  return { children: root?.children ?? [], truncated: tree.truncated };
}

export function textKbContainer(tree: EntryTree): KnowledgeTreeNode | null {
  return tree.children.find((node) => node.is_dir && node.name === TEXT_KB_CONTAINER_NAME) ?? null;
}

/** 云盘一级的可用条目数，与入口下有内容的文本知识库数。 */
export function entryCounts(tree: EntryTree): { items: number; kbs: number } {
  const container = textKbContainer(tree);
  return {
    items: tree.children.filter(hasContent).length,
    kbs: container ? container.children.filter((kb) => kb.is_dir && hasContent(kb)).length : 0,
  };
}

/** 容器下各知识库 uuid → 文件与文档数。 */
export function kbDocCounts(tree: EntryTree): Map<string, number> {
  const container = textKbContainer(tree);
  return new Map(
    (container?.children ?? []).map((kb) => [kb.object_uuid, contentCount(kb)] as const),
  );
}
