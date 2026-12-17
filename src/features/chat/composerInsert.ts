import { useEffect, type RefObject } from "react";
import { create } from "zustand";
import { composerNodes, isComposerContentEmpty, type ComposerContent } from "./composerContent";
import { registerComposerRoot } from "./composerRoots";
import { dropTrailingBreak, endsWithLineBreak } from "./composer/composerLines";
import { COMPOSER_LINE_BREAK } from "./composer/constants";

type InsertFn = (content: ComposerContent) => void;

/** 每个挂载中的对话视图登记自己输入框的「追加文字」入口，供消息区右键「复制到对话框」使用。 */
const inserters = new Map<string, InsertFn>();

/** 哪些对话的输入框已挂载；响应式副本，让「复制到哪个对话」的候选随分屏开关更新。 */
export const useComposerInsertRegistry = create<{ ids: Record<string, true> }>(() => ({
  ids: {},
}));

function syncRegistry() {
  const ids: Record<string, true> = {};
  for (const id of inserters.keys()) ids[id] = true;
  useComposerInsertRegistry.setState({ ids });
}

/** 等待输入框挂载的写入请求：新开对话后输入框还没渲染，立刻写会找不到目标。 */
interface PendingInsert {
  content: ComposerContent;
  queuedAt: number;
}

const pendingInserts = new Map<string, PendingInsert[]>();

/** 排队内容的有效期：超过这个时间还没挂载就丢弃，避免切走窗口后回来突然冒出旧引用。 */
export const PENDING_INSERT_TTL_MS = 8000;

/** DOM 上标记对话视图所属 thread，右键时由选区位置反查要写入哪个输入框。 */
export const THREAD_VIEW_ID_ATTR = "data-thread-view-id";

export function insertIntoComposer(threadId: string, content: ComposerContent): boolean {
  const insert = inserters.get(threadId);
  if (!insert || isComposerContentEmpty(content)) return false;
  insert(content);
  return true;
}

/**
 * 写入内容；输入框还没挂载时先记下来，等它注册时再补写。
 * 「引用到新对话」在 createThread 之后立刻调用，走的就是这条路径。
 */
export function queueComposerInsert(threadId: string, content: ComposerContent): void {
  if (isComposerContentEmpty(content)) return;
  if (insertIntoComposer(threadId, content)) return;
  const list = pendingInserts.get(threadId) ?? [];
  list.push({ content, queuedAt: Date.now() });
  pendingInserts.set(threadId, list);
}

/** 是否还有排队等输入框挂载的写入（如「引用到新对话」刚建的对话）；这也算草稿。 */
export function hasPendingComposerInsert(threadId: string): boolean {
  return (pendingInserts.get(threadId)?.length ?? 0) > 0;
}

/** 选区所在的对话视图 thread id（选区不在对话视图内时为 null）。 */
export function threadIdOfNode(node: Node | null): string | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  return (
    element?.closest<HTMLElement>(`[${THREAD_VIEW_ID_ATTR}]`)?.getAttribute(THREAD_VIEW_ID_ATTR) ??
    null
  );
}

/**
 * 把文字或引用块追加到输入框末尾：保留已有正文与附件 / 引用 chip，与已有内容之间换一行，
 * 然后把光标放到末尾并聚焦。
 *
 * 末尾的那个 `<br>`（删空后的占位、或一行末尾不占行的 `<br>`）先去掉再追加：接在它后面会让它变成
 * 真换行，新内容上方凭空多一行空行。内容已经以换行结尾时不再补换行。
 */
export function useComposerInsertTarget(
  threadId: string | null,
  editableRef: RefObject<HTMLDivElement | null>,
  syncFromDom: () => void,
) {
  useEffect(() => {
    if (!threadId) return;
    const insert: InsertFn = (content) => {
      const el = editableRef.current;
      if (!el) return;
      dropTrailingBreak(el);
      const hasContent = (el.textContent ?? "").trim().length > 0;
      if (hasContent && !endsWithLineBreak(el)) {
        el.appendChild(document.createTextNode(COMPOSER_LINE_BREAK));
      }
      el.append(...composerNodes(content));
      syncFromDom();
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    };
    inserters.set(threadId, insert);
    const unregisterRoot = registerComposerRoot(threadId, () => editableRef.current);
    syncRegistry();
    // 挂载前排队的内容在这里补写；过期的（用户早已切走）直接丢弃。输入框还没搬到位
    // 时先留着，等它真正可写再消费，否则引用会静默丢掉。
    const queued = pendingInserts.get(threadId);
    if (queued && editableRef.current) {
      pendingInserts.delete(threadId);
      const now = Date.now();
      for (const item of queued) {
        if (now - item.queuedAt <= PENDING_INSERT_TTL_MS) insert(item.content);
      }
    }
    return () => {
      if (inserters.get(threadId) === insert) inserters.delete(threadId);
      unregisterRoot();
      syncRegistry();
    };
  }, [editableRef, syncFromDom, threadId]);
}
