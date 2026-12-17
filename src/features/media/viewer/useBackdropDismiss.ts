/**
 * 遮罩空白处点击关闭：挂到「露出遮罩」的各层元素上（查看器根、舞台、画布内容层）。
 * 按下与点击都必须落在挂载元素本身（`target === currentTarget`），
 * 这样点图片、按钮、浮条都不会关；在图片上按下拖到遮罩松开时，按下目标对不上，也不会误关。
 */
import { useRef, type MouseEvent, type PointerEvent } from "react";

export interface BackdropDismissHandlers {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onClick: (event: MouseEvent<HTMLElement>) => void;
}

export function useBackdropDismiss(
  enabled: boolean,
  onDismiss: () => void,
): BackdropDismissHandlers {
  // 同一次按下会冒泡经过多层，每层记录的都是同一个 event.target。
  const downTarget = useRef<EventTarget | null>(null);
  return {
    onPointerDown: (event) => {
      // 按下时不可用（如右键菜单开着、编辑态）就不记，避免菜单关掉后同一次点击连带关闭查看器。
      downTarget.current = enabled ? event.target : null;
    },
    onClick: (event) => {
      if (event.target !== event.currentTarget) return;
      const pressedHere = downTarget.current === event.target;
      downTarget.current = null;
      if (enabled && pressedHere) onDismiss();
    },
  };
}
