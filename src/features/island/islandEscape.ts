/**
 * 胶囊里的 Esc 优先级：切换列表、对话菜单、行内重命名、删除确认开着时，Esc 只关最上面那一层；
 * 全都没开时才轮到胶囊自己的「Esc 收起」。
 *
 * 各层自己的关闭逻辑（Floating UI 的 dismiss、弹窗的 Esc、输入框的 onKeyDown）挂在 document
 * 或 React 根上，关掉之后同一次按键还会冒到胶囊挂在 window 上的监听——那时状态可能已经提交、
 * 「是否有层开着」已经读不准了。所以在 window **捕获**阶段先登记：有层开着就 `preventDefault`
 * 标记这次 Esc 已被消费、并关掉栈顶那层；胶囊的监听看到 `defaultPrevented` 就不收起。
 */
import { useEffect, useRef } from "react";

const ESCAPE_KEY = "Escape";

/** 后开的在栈顶；每层只给一个关闭回调。 */
const layers: Array<() => void> = [];

function onEscapeCapture(event: KeyboardEvent): void {
  if (event.key !== ESCAPE_KEY || event.isComposing || layers.length === 0) return;
  event.preventDefault();
  layers[layers.length - 1]?.();
}

/** 压入一层；返回出栈函数。第一层压入时挂上捕获监听，最后一层出栈时摘掉。 */
export function pushIslandEscapeLayer(close: () => void): () => void {
  if (layers.length === 0) window.addEventListener("keydown", onEscapeCapture, true);
  layers.push(close);
  return () => {
    const index = layers.lastIndexOf(close);
    if (index >= 0) layers.splice(index, 1);
    if (layers.length === 0) window.removeEventListener("keydown", onEscapeCapture, true);
  };
}

export function islandEscapeLayerCount(): number {
  return layers.length;
}

/** `active` 期间占一层；`close` 取最新的那个，不因回调身份变化而重新入栈（会打乱栈序）。 */
export function useIslandEscapeLayer(active: boolean, close: () => void): void {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => {
    if (!active) return undefined;
    return pushIslandEscapeLayer(() => closeRef.current());
  }, [active]);
}

/** 胶囊的 Esc 收起判据：没被上面的层消费，且焦点不在可编辑区（输入框里的 Esc 交给输入框）。 */
export function shouldCollapseOnEscape(event: KeyboardEvent): boolean {
  if (event.key !== ESCAPE_KEY || event.defaultPrevented) return false;
  const target = event.target as HTMLElement | null;
  return !target?.closest?.("input, textarea, [contenteditable='true']");
}
