/**
 * 窗口边缘缩放期间挂在 `<html>` 上的降载 class。与 Win10 专版标题栏拖动用的
 * `sd-window-dragging` 刻意分开命名，两套规则互不覆盖。
 */
export const WINDOW_RESIZING_CLASS = "sd-window-resizing";

/** 最后一次 resize 事件后多久撤掉降载 class；系统缩放期间 resize 事件的间隔远小于它。 */
export const WINDOW_RESIZE_SETTLE_MS = 150;
