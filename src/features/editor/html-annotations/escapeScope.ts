/**
 * 注释模式的 Esc 只管预览自己：焦点在预览区域（iframe 与注释层所在容器）里才处理，
 * 对话输入框、其他分屏里的 Esc 原样放行；输入法组字时的 Esc 是取消组字，也不处理。
 */
import { ESCAPE_KEY, IME_PROCESS_KEY_CODE } from "./constants";

export function isComposingEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === IME_PROCESS_KEY_CODE;
}

/** 焦点是否落在预览区域内（iframe 与注释层共同的父容器）。 */
export function focusInPreview(iframe: HTMLIFrameElement | null): boolean {
  const container = iframe?.parentElement;
  const active = document.activeElement;
  return Boolean(container && active && container.contains(active));
}

/** 这次按键是否该由注释层的 Esc 逐级退出处理。 */
export function isPreviewEscape(event: KeyboardEvent, iframe: HTMLIFrameElement | null): boolean {
  return event.key === ESCAPE_KEY && !isComposingEvent(event) && focusInPreview(iframe);
}
