/**
 * 新对话草稿输入框登记：草稿还没有 threadId，`composerRoots` 里查不到（`useComposerInsertTarget`
 * 只登记有 id 的对话），`composerForThread(CHAT_CHIP_DRAFT_THREAD_ID)` 从这里取。
 *
 * 由 `useComposerAttachmentSink` 在「无 threadId、非气泡编辑、当前标签」的输入框上登记。
 * 同时有几个草稿（分屏两栏都是新对话、任务编排里的新对话）时：聚焦栏优先，其次最后登记的。
 */
type RootGetter = () => HTMLElement | null;

interface DraftEntry {
  getRoot: RootGetter;
  primary: boolean;
  seq: number;
}

const drafts = new Set<DraftEntry>();
const listeners = new Set<() => void>();
let seq = 0;

function notify(): void {
  for (const listener of listeners) listener();
}

/** 登记一个草稿输入框；返回注销函数。 */
export function registerDraftComposer(getRoot: RootGetter, primary: boolean): () => void {
  seq += 1;
  const entry: DraftEntry = { getRoot, primary, seq };
  drafts.add(entry);
  notify();
  return () => {
    if (drafts.delete(entry)) notify();
  };
}

/** 当前挂着的全部草稿输入框（输入框焦点恢复按它认出「这是对话输入框」）。 */
export function allDraftComposerRoots(): HTMLElement[] {
  return Array.from(drafts).flatMap((entry) => {
    const root = entry.getRoot();
    return root?.isConnected ? [root] : [];
  });
}

/** 草稿输入框登记 / 注销时回调；返回取消订阅。 */
export function subscribeDraftComposers(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 当前挂着的草稿输入框（聚焦栏优先，其次最后登记的）；没有时为 null。 */
export function draftComposerRoot(): HTMLElement | null {
  let best: { root: HTMLElement; entry: DraftEntry } | null = null;
  for (const entry of drafts) {
    const root = entry.getRoot();
    if (!root?.isConnected) continue;
    const better =
      !best ||
      (entry.primary && !best.entry.primary) ||
      (entry.primary === best.entry.primary && entry.seq > best.entry.seq);
    if (better) best = { root, entry };
  }
  return best?.root ?? null;
}
