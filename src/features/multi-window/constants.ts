/** 「对话归窗口」的宿主错误码（`commands/window_threads.rs`，登记见 docs/error-codes.md）。 */
export const THREAD_OWNER_ERROR = {
  /** `thread_open_in_new_window`：对话已在别的窗口打开，改为把那个窗口切到前台。 */
  IN_OTHER_WINDOW: "THREAD_IN_OTHER_WINDOW",
  /** `thread_focus_owner_window`：没有别的窗口打开它，调用方就地打开。 */
  NOT_IN_OTHER_WINDOW: "THREAD_NOT_IN_OTHER_WINDOW",
} as const;

/** 本窗口打开的对话集合变化后，隔这么久（毫秒）才上报宿主，连续开关标签只报一次。 */
export const WINDOW_THREADS_SYNC_DEBOUNCE_MS = 150;
