import { create } from "zustand";

import { logger } from "../../platform/log";

export type SystemReminderTone = "info" | "warning" | "critical";

export interface SystemReminder {
  id: string;
  tone: SystemReminderTone;
  title: string;
  message?: string;
  priority?: number;
  action?: () => void | Promise<void>;
  /**
   * 自动消失时长（毫秒）；缺省为常驻，必须由用户点掉。
   *
   * 是否自动消失由**发布方**决定而不是由展示层统一定时：更新可用、配额告警这类
   * 提醒的价值就在于赖着不走，产物就绪这类只是告知"东西在那儿了"，挡着界面反而
   * 添乱。
   */
  autoDismissMs?: number;
}

interface SystemReminderState {
  reminders: SystemReminder[];
  push: (reminder: SystemReminder) => void;
  upsert: (reminder: SystemReminder) => void;
  dismiss: (id: string) => void;
  activate: (id: string) => Promise<void>;
  reset: () => void;
  /** 内部动作：按 `autoDismissMs` 重置该 id 的自动消失计时器。 */
  scheduleAutoDismiss: (reminder: SystemReminder) => void;
}

function orderReminders(reminders: SystemReminder[]): SystemReminder[] {
  return [...reminders].sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0));
}

/**
 * 在途的自动消失计时器（按 id）。放在 store 外而不是 state 里：它不参与渲染，进了
 * state 只会让每次 upsert 都触发一次无意义的订阅通知。
 */
const autoDismissTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelAutoDismiss(id: string): void {
  const timer = autoDismissTimers.get(id);
  if (timer === undefined) return;
  clearTimeout(timer);
  autoDismissTimers.delete(id);
}

export const useSystemReminderStore = create<SystemReminderState>((set, get) => ({
  reminders: [],

  push: (reminder) => {
    if (get().reminders.some((item) => item.id === reminder.id)) return;
    set((state) => ({ reminders: orderReminders([...state.reminders, reminder]) }));
    get().scheduleAutoDismiss(reminder);
  },

  upsert: (reminder) => {
    set((state) => ({
      reminders: orderReminders([
        ...state.reminders.filter((item) => item.id !== reminder.id),
        reminder,
      ]),
    }));
    // 同 id 覆盖要重新计时：又产出一个文件时提醒被刷新成新内容，倒计时理应从头开始。
    get().scheduleAutoDismiss(reminder);
  },

  scheduleAutoDismiss: (reminder) => {
    cancelAutoDismiss(reminder.id);
    const delay = reminder.autoDismissMs;
    if (delay === undefined || delay <= 0) return;
    autoDismissTimers.set(
      reminder.id,
      setTimeout(() => {
        autoDismissTimers.delete(reminder.id);
        get().dismiss(reminder.id);
      }, delay),
    );
  },

  dismiss: (id) => {
    cancelAutoDismiss(id);
    set((state) => ({ reminders: state.reminders.filter((item) => item.id !== id) }));
  },

  activate: async (id) => {
    const reminder = get().reminders.find((item) => item.id === id);
    if (!reminder) return;
    try {
      await reminder.action?.();
    } catch (error) {
      logger.error(`系统提醒动作失败 [${id}]:`, error);
    } finally {
      get().dismiss(id);
    }
  },

  reset: () => {
    for (const id of [...autoDismissTimers.keys()]) cancelAutoDismiss(id);
    set({ reminders: [] });
  },
}));
