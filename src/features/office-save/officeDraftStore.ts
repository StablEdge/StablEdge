/**
 * Office 编辑草稿缓存（模块级，按路径）。
 *
 * 编辑区只挂载激活标签（`EditorPane` 只渲染 active tab 的主体），切走标签会卸载
 * PPTX / DOCX / XLSX 编辑器，组件内的 original / model 随之丢失。编辑器在有未保存
 * 修改时持续把草稿写到这里，重新挂载时恢复；关闭标签、保存成功、恢复版本或选
 * 「不保存」时清除。
 *
 * 草稿只在本进程内存里，不落盘、不进 pending-edits / edit_cache。本模块不依赖任何
 * store（`editorFileActions` 关闭标签时要调用它，反向依赖会成环）。
 *
 * 两种草稿共用一个缓存：
 * - 整模型草稿 `OfficeDraft`（PPT / Word / 旧 Excel 网格）：存整份模型和 dataUrl；
 * - 会话草稿 `OfficeSessionDraft`（Canvas Excel，设计 11.1）：只存压好的 ChangeSet、底稿指纹和编辑器自己的
 *   载荷（操作日志、撤销栈、视图状态），保存时按路径交给宿主，不带 dataUrl。
 * `getOfficeDraft` 只返回整模型草稿，`getOfficeSessionDraft` 只返回会话草稿，新旧 Excel 编辑器互不误用。
 */
import type { OfficeChangeSet } from "../../generated/commands";
import { OFFICE_DRAFT_CACHE_MAX, type OfficeDocKind } from "./constants";

export interface OfficeDraft<M = unknown> {
  kind: OfficeDocKind;
  /** 上次落盘时的模型（生成 ChangeSet 的基线）。 */
  original: M;
  /** 当前编辑中的模型。 */
  model: M;
  /** 生成 original 的 data URL；保存时作为 worker 输入，保证 ChangeSet 与基线一致。 */
  dataUrl: string;
  /** original → model 的改动，保存时原样交给宿主。 */
  changeSet: OfficeChangeSet;
  session?: undefined;
}

/** 会话草稿：编辑状态在 worker 会话里，这里只留保存和重放要用的东西。 */
export interface OfficeSessionDraft<P = unknown> {
  kind: OfficeDocKind;
  session: true;
  /** 底稿（会话打开或上次保存时的磁盘内容）的 SHA-256，保存时作 base_hash。 */
  baseHash: string;
  /** 相对底稿的改动（已压缩），保存时原样交给宿主。 */
  changeSet: OfficeChangeSet;
  /** 编辑器自己的载荷，本模块不解读。 */
  payload: P;
}

export type AnyOfficeDraft = OfficeDraft | OfficeSessionDraft;

/** Map 的插入顺序即最近使用顺序：读写都会挪到末尾。 */
const drafts = new Map<string, AnyOfficeDraft>();

function touch(path: string, draft: AnyOfficeDraft): void {
  drafts.delete(path);
  drafts.set(path, draft);
}

/** 取整模型草稿并刷新最近使用顺序；类型不符或是会话草稿返回 null。 */
export function getOfficeDraft<M>(path: string, kind: OfficeDocKind): OfficeDraft<M> | null {
  const draft = drafts.get(path);
  if (!draft || draft.kind !== kind || draft.session) return null;
  touch(path, draft);
  return draft as OfficeDraft<M>;
}

/** 取会话草稿并刷新最近使用顺序；类型不符或是整模型草稿返回 null。 */
export function getOfficeSessionDraft<P>(
  path: string,
  kind: OfficeDocKind,
): OfficeSessionDraft<P> | null {
  const draft = drafts.get(path);
  if (!draft || draft.kind !== kind || !draft.session) return null;
  touch(path, draft);
  return draft as OfficeSessionDraft<P>;
}

/** 只读查看草稿（不改最近使用顺序）。 */
export function peekOfficeDraft(path: string): AnyOfficeDraft | null {
  return drafts.get(path) ?? null;
}

/**
 * 写入草稿。超出上限时丢最旧的几份，返回被丢弃的路径，
 * 由调用方清掉这些标签的未保存标记（草稿没了就保存不了，不能还显示未保存）。
 */
export function putOfficeDraft<M>(
  path: string,
  draft: OfficeDraft<M> | OfficeSessionDraft<M>,
): string[] {
  touch(path, draft as AnyOfficeDraft);
  const evicted: string[] = [];
  while (drafts.size > OFFICE_DRAFT_CACHE_MAX) {
    const oldest = drafts.keys().next().value;
    if (oldest === undefined) break;
    drafts.delete(oldest);
    evicted.push(oldest);
  }
  return evicted;
}

export function hasOfficeDraft(path: string): boolean {
  return drafts.has(path);
}

export function clearOfficeDraft(path: string): void {
  drafts.delete(path);
}

/** 测试用：清空全部草稿。 */
export function clearAllOfficeDrafts(): void {
  drafts.clear();
}
