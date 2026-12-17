/**
 * 输入框 / 编辑态气泡里工作区对象引用 chip 的点击分发：关闭按钮 → 移除 chip 并回调
 * 同步；chip 主体 → 回跳到它指向的对象。两处 contentEditable 共用，避免各自复制一遍。
 *
 * 返回是否已处理（命中 chip），调用方据此提前返回。
 */
import {
  CONTEXT_REF_ATTR,
  CONTEXT_REF_CLOSE_ATTR,
  CONTEXT_REF_DATA_ATTR,
  parseContextRef,
} from "./chatInput";
import { revealContextReference } from "../editor/revealContextReference";

export function handleContextReferenceChipClick(
  target: HTMLElement,
  onChanged: () => void,
): boolean {
  if (target.getAttribute?.(CONTEXT_REF_CLOSE_ATTR)) {
    target.closest?.(`[${CONTEXT_REF_ATTR}]`)?.remove();
    onChanged();
    return true;
  }
  const chip = target.closest?.(`[${CONTEXT_REF_ATTR}]`);
  if (!chip) return false;
  const ref = parseContextRef(chip.getAttribute(CONTEXT_REF_DATA_ATTR) || "");
  if (ref) revealContextReference(ref);
  return true;
}
