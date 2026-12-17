/**
 * 待办卡「接收」的过程状态（接收中 / 失败原因），按卡片 id 记在内存里：
 * 切到别的对话再切回来、示例卡区重新挂载，转圈和失败原因都还在；成功后这件会从候选里消失。
 */
import { create } from "zustand";
import {
  taskActionErrorText,
  type TaskActionErrorText,
} from "../../issues/colleague/taskActionError";
import { TODO_ERROR_NO_ISSUE_KEY } from "./todoConstants";
import { TodoAcceptedWithoutIssueError } from "./todoAccept";

interface TodoCardState {
  busy: Readonly<Record<string, true>>;
  errors: Readonly<Record<string, TaskActionErrorText>>;
  /** 正在接收就不重复发；只有这一次真的成功才返回 true（没发、失败都是 false）。 */
  run: (id: string, task: () => Promise<void>) => Promise<boolean>;
  dismissError: (id: string) => void;
}

function without<T>(map: Readonly<Record<string, T>>, id: string): Record<string, T> {
  const next = { ...map };
  delete next[id];
  return next;
}

/** 失败原因：待办页同一套错误码文案（pages 命名空间）；接受了却没建好待办另给一句。 */
export function todoErrorText(error: unknown): TaskActionErrorText {
  if (error instanceof TodoAcceptedWithoutIssueError) {
    return { key: TODO_ERROR_NO_ISSUE_KEY, detail: "" };
  }
  return taskActionErrorText(error);
}

export const useTodoCardStore = create<TodoCardState>()((set, get) => ({
  busy: {},
  errors: {},
  run: async (id, task) => {
    if (get().busy[id]) return false;
    set((s) => ({ busy: { ...s.busy, [id]: true }, errors: without(s.errors, id) }));
    try {
      await task();
      set((s) => ({ busy: without(s.busy, id) }));
      return true;
    } catch (error) {
      const text = todoErrorText(error);
      set((s) => ({ busy: without(s.busy, id), errors: { ...s.errors, [id]: text } }));
      return false;
    }
  },
  dismissError: (id) => set((s) => ({ errors: without(s.errors, id) })),
}));
