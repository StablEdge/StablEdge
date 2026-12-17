/**
 * 图片画布交互（滚轮缩放、拖动平移）的常量：编辑区 `ImagePreview` 与媒体查看器共用。
 */

/** `PointerEvent.button`：左键拖动平移（图片超出视口时）、中键随时平移。 */
export const PRIMARY_POINTER_BUTTON = 0;
export const MIDDLE_POINTER_BUTTON = 1;

/** 左键按下后移动超过这个距离（px）才算拖动平移；以内仍按单击处理（如点留白关闭查看器）。 */
export const DRAG_PAN_THRESHOLD_PX = 4;

/** 在这些元素上按下不开始平移：按钮、链接、表单控件、缩放浮条。 */
export const PAN_IGNORE_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [data-zoom-pan-toolbar]';

/**
 * 放大上限至少要能到原图像素的这个倍数：小图适应窗口时不缩小，固定上限只够放到原图几倍、看不清像素；
 * 大图适应窗口后缩得很小，固定上限往往还不到原图 1 倍。
 */
export const MAX_NATURAL_ZOOM_SCALE = 16;

export const WHEEL_EVENT = "wheel";
/** 滚轮监听必须非 passive，才能 `preventDefault` 挡住外层容器跟着滚。 */
export const WHEEL_LISTENER_OPTIONS: AddEventListenerOptions = { passive: false };
