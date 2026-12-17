/**
 * 包裹附件进输入框的附件状态：与用户自己加文件、加图片同一条管线（`attachedFiles`），
 * 附件 chip 照常显示在包裹后面；删掉包裹时把它带来的附件一并删掉（DOM chip + 状态）。
 *
 * 输入框的附件状态在 React 里（`useChatAttachments`），`insertPluginChip` 在 React 之外调：
 * 每个编辑区登记一个「附件入口」（按编辑区元素查），并用 MutationObserver 盯着包裹被删。
 */
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import {
  mergeAttachedFiles,
  type AttachedFile,
} from "../../../components/Chat/chatInput/chipFactory";
import {
  FILE_PATH_ATTR,
  PLUGIN_CHIP_DATA_ATTR,
  PLUGIN_CHIP_KEY_ATTR,
  PLUGIN_CHIP_OWNER_ATTR,
} from "./constants";
import type { PluginChatChip } from "./hostTypes";
import { registerDraftComposer } from "./pluginChipDraftRoots";
import { parsePluginChipRef } from "./pluginChipRef";

export interface ComposerAttachmentSink {
  /** 追加附件（同一 id 不重复）。 */
  add: (files: AttachedFile[]) => void;
  /** 去掉某个包裹带来的附件。 */
  removeOwned: (ownerChipKey: string) => void;
  /** 按 DOM 重算输入框正文（发送按钮、草稿持久化看它）。 */
  sync: () => void;
}

interface SinkEntry {
  sink: ComposerAttachmentSink;
  /** 经这个入口放进来、还没删掉的包裹 key。 */
  owners: Set<string>;
}

const sinks = new WeakMap<HTMLElement, SinkEntry>();

const KEY_PREFIX = "pc-";
const KEY_RADIX = 36;
let keySeq = 0;

/** 输入框里一次放入（或一次回填）的包裹 key，只在本页面内唯一。 */
export function newPluginChipKey(): string {
  keySeq += 1;
  return `${KEY_PREFIX}${Date.now().toString(KEY_RADIX)}-${keySeq}`;
}

/** 宿主返回的附件 → 输入框附件（字段对照 `stageExternalAttachment` 的返回）。 */
export function attachedFilesOf(chip: PluginChatChip, ownerChipKey: string): AttachedFile[] {
  return chip.attachments.map((item) => ({
    id: item.id,
    name: item.name,
    size: item.size,
    path: item.storedPath,
    isDirectory: false,
    ...(item.thumbnailDataUrl ? { thumbnailUrl: item.thumbnailDataUrl } : {}),
    ownerChipKey,
  }));
}

function liveOwnerKeys(el: HTMLElement): Set<string> {
  return new Set(
    Array.from(el.querySelectorAll(`[${PLUGIN_CHIP_KEY_ATTR}]`), (node) =>
      node.getAttribute(PLUGIN_CHIP_KEY_ATTR),
    ).filter((key): key is string => Boolean(key)),
  );
}

/**
 * 包裹已经不在编辑区里时，删掉它带来的附件 chip，并从附件状态里去掉；返回被清掉的包裹 key。
 * 删除附件 chip 本身会再触发一次观察，那时已无孤儿，不会循环。
 */
export function sweepOrphanAttachments(el: HTMLElement): string[] {
  const live = liveOwnerKeys(el);
  const orphans = new Set<string>();
  for (const node of Array.from(el.querySelectorAll(`[${PLUGIN_CHIP_OWNER_ATTR}]`))) {
    const owner = node.getAttribute(PLUGIN_CHIP_OWNER_ATTR) ?? "";
    if (live.has(owner)) continue;
    // 附件 chip 后面那个分隔空格一起去掉，免得留下一串空格。
    const next = node.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE && next.textContent === " ") next.remove();
    node.remove();
    orphans.add(owner);
  }
  const entry = sinks.get(el);
  if (entry) {
    for (const owner of entry.owners) if (!live.has(owner)) orphans.add(owner);
    for (const owner of orphans) {
      entry.owners.delete(owner);
      entry.sink.removeOwned(owner);
    }
    if (orphans.size > 0) entry.sink.sync();
  }
  return Array.from(orphans);
}

/** 登记编辑区的附件入口；返回注销函数。 */
export function registerComposerAttachmentSink(
  el: HTMLElement,
  sink: ComposerAttachmentSink,
): () => void {
  const entry: SinkEntry = { sink, owners: new Set() };
  sinks.set(el, entry);
  const observer = new MutationObserver(() => sweepOrphanAttachments(el));
  observer.observe(el, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    if (sinks.get(el) === entry) sinks.delete(el);
  };
}

/**
 * 回填（撤回 / 编辑、草稿恢复）后把附件接回所属包裹：按包裹引用里记下的 storedPath 找还没有归属的
 * 文件 chip，打上 owner 属性，并把 `files`（回填返回的附件列表）里对应条目换成带 `ownerChipKey` 的副本。
 * 之后删掉包裹时附件一并删掉（同放入时）。返回接上的包裹 key。
 */
export function relinkPluginChipAttachments(el: HTMLElement, files: AttachedFile[]): string[] {
  const unowned = Array.from(el.querySelectorAll<HTMLElement>(`[${FILE_PATH_ATTR}]`)).filter(
    (node) => !node.hasAttribute(PLUGIN_CHIP_OWNER_ATTR),
  );
  const keys: string[] = [];
  for (const chip of Array.from(el.querySelectorAll<HTMLElement>(`[${PLUGIN_CHIP_DATA_ATTR}]`))) {
    const paths = parsePluginChipRef(chip.getAttribute(PLUGIN_CHIP_DATA_ATTR) ?? "")?.files ?? [];
    const key = chip.getAttribute(PLUGIN_CHIP_KEY_ATTR) ?? newPluginChipKey();
    let linked = false;
    for (const path of paths) {
      const index = unowned.findIndex((node) => node.getAttribute(FILE_PATH_ATTR) === path);
      if (index < 0) continue;
      unowned.splice(index, 1)[0].setAttribute(PLUGIN_CHIP_OWNER_ATTR, key);
      const fileIndex = files.findIndex((file) => file.path === path && !file.ownerChipKey);
      if (fileIndex >= 0) files[fileIndex] = { ...files[fileIndex], ownerChipKey: key };
      linked = true;
    }
    if (!linked) continue;
    chip.setAttribute(PLUGIN_CHIP_KEY_ATTR, key);
    keys.push(key);
  }
  const entry = sinks.get(el);
  if (entry) for (const key of keys) entry.owners.add(key);
  return keys;
}

/** 把一个包裹带来的附件交给编辑区的附件状态；编辑区没登记入口时返回 false。 */
export function deliverChipAttachments(
  el: HTMLElement,
  ownerChipKey: string,
  files: AttachedFile[],
): boolean {
  const entry = sinks.get(el);
  if (!entry) return false;
  if (files.length > 0) {
    entry.owners.add(ownerChipKey);
    entry.sink.add(files);
  }
  entry.sink.sync();
  return true;
}

/** 新对话草稿输入框：没有 threadId、不是气泡编辑；`primary` = 聚焦栏。 */
export interface DraftComposerFlags {
  draft: boolean;
  primary: boolean;
}

const NOT_DRAFT: DraftComposerFlags = { draft: false, primary: false };

/**
 * `useChatAttachments` 里接一行：本编辑区的附件状态对插件包裹开放；草稿输入框（当前标签）
 * 另登记给 `composerForThread(CHAT_CHIP_DRAFT_THREAD_ID)`。
 */
export function useComposerAttachmentSink(
  editableRef: RefObject<HTMLElement | null>,
  setAttachedFiles: Dispatch<SetStateAction<AttachedFile[]>>,
  syncFromDom: () => unknown,
  active: boolean,
  { draft, primary }: DraftComposerFlags = NOT_DRAFT,
): void {
  useEffect(() => {
    const el = editableRef.current;
    if (!el) return undefined;
    return registerComposerAttachmentSink(el, {
      add: (files) => setAttachedFiles((prev) => mergeAttachedFiles(prev, files)),
      removeOwned: (owner) =>
        setAttachedFiles((prev) => prev.filter((file) => file.ownerChipKey !== owner)),
      sync: () => void syncFromDom(),
    });
  }, [editableRef, setAttachedFiles, syncFromDom, active]);
  useEffect(() => {
    if (!draft || !active) return undefined;
    return registerDraftComposer(() => editableRef.current, primary);
  }, [editableRef, draft, active, primary]);
}
