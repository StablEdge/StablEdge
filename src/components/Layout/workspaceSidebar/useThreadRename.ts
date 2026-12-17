/**
 * 侧栏对话行的行内改名（0036：改名输入框闪退）。
 *
 * 编辑态和草稿放在模块级 store 里（同一时刻只有一条对话在改名），不放在行组件自己的 state：
 * 对话行会被重挂载——外层包装结构变化（如普通行变成主对话行），对话在置顶 / 最近 /
 * 临时保留几段之间移动，悬浮抽屉卸载重挂——行内 state 跟着清零，输入框就凭空消失、已输入的字也没了。
 *
 * 失焦提交只认「焦点真的移到了页面里的别处」，在失焦后的下一个微任务里判断：
 * - 页面整体失焦（切到别的窗口、内嵌浏览器原生子视图在右键菜单关闭后恢复显示时抢走焦点）时
 *   `document.hasFocus()` 为假，输入框仍是 activeElement，回到窗口焦点会自己回来，不提交；
 * - 行被重挂载时新输入框已在同一次提交里 autoFocus 接住焦点，不提交；
 * - 行被彻底卸掉（被挤出列表、抽屉收起）且没收到失焦事件时，按已输入内容提交，不留悬空的编辑态。
 */
import { useEffect, useRef } from "react";
import { create } from "zustand";

/** 改名输入框上的标记，值为对话 id：判断焦点是否已被同一条对话的新输入框接住。 */
export const THREAD_RENAME_INPUT_ATTR = "data-thread-rename";

interface ThreadRenameState {
  /** 正在改名的对话；没有时为 `null`。 */
  editingId: string | null;
  draft: string;
  start: (id: string, title: string) => void;
  setDraft: (draft: string) => void;
  /** 结束 `id` 的改名（提交或取消之后调用）；别的对话在改名时不受影响。 */
  finish: (id: string) => void;
}

export const useThreadRenameStore = create<ThreadRenameState>((set) => ({
  editingId: null,
  draft: "",
  start: (id, title) => set({ editingId: id, draft: title }),
  setDraft: (draft) => set({ draft }),
  finish: (id) => set((state) => (state.editingId === id ? { editingId: null, draft: "" } : state)),
}));

type RenameHandler = (id: string, title: string) => void;

interface Latest {
  title: string;
  onRename: RenameHandler;
}

/** 每条对话当前挂着几行（同一条对话可能正从一处挪到另一处）。 */
const mountedRows = new Map<string, number>();

function commit(id: string, latest: Latest): void {
  const state = useThreadRenameStore.getState();
  if (state.editingId !== id) return;
  const next = state.draft.trim();
  state.finish(id);
  if (next && next !== latest.title) latest.onRename(id, next);
}

function focusKeptFor(id: string): boolean {
  if (!document.hasFocus()) return true;
  const active = document.activeElement;
  return active instanceof HTMLElement && active.getAttribute(THREAD_RENAME_INPUT_ATTR) === id;
}

export function useThreadRename(thread: { id: string; title: string }, onRename: RenameHandler) {
  const { id, title } = thread;
  const isEditing = useThreadRenameStore((s) => s.editingId === id);
  const draft = useThreadRenameStore((s) => (s.editingId === id ? s.draft : title));
  const latest = useRef<Latest>({ title, onRename });
  useEffect(() => {
    latest.current = { title, onRename };
  });

  useEffect(() => {
    mountedRows.set(id, (mountedRows.get(id) ?? 0) + 1);
    const ref = latest;
    return () => {
      mountedRows.set(id, (mountedRows.get(id) ?? 1) - 1);
      queueMicrotask(() => {
        if ((mountedRows.get(id) ?? 0) > 0) return;
        mountedRows.delete(id);
        commit(id, ref.current);
      });
    };
  }, [id]);

  return {
    isEditing,
    draft,
    setDraft: (value: string) => useThreadRenameStore.getState().setDraft(value),
    start: () => useThreadRenameStore.getState().start(id, title),
    commit: () => commit(id, latest.current),
    cancel: () => useThreadRenameStore.getState().finish(id),
    onBlur: () => {
      queueMicrotask(() => {
        if (!focusKeptFor(id)) commit(id, latest.current);
      });
    },
    inputProps: { [THREAD_RENAME_INPUT_ATTR]: id },
  };
}
