/**
 * 切换对话时同步活动工作区（fs_guard + sidecar scope）的去抖窗口。
 *
 * 连续切换对话（键盘翻页、批量恢复标签）只推最后一次；窗口内的调用共享同一结果。
 */
export const WORKSPACE_SYNC_DEBOUNCE_MS = 100;
