import { useLayoutEffect, useRef } from "react";
import type { ThreadHostRegistry } from "./threadHostRegistry";

export const THREAD_SLOT_ATTR = "data-chat-thread-slot";
const KEY_SEPARATOR = "\n";

/**
 * 栏里的对话视图槽位：按 `keys` 顺序把宿主节点摆进来。
 *
 * 槽位的布局副作用必须先于视图自己的布局副作用（视图要在已挂进文档的节点里量尺寸），
 * 所以 `ThreadViewHosts` 渲染在各栏之后；卸载时先把宿主挪去停车位——React 删除子树时
 * 先跑这里的清理、后摘 DOM，宿主就不会随槽位一起离开文档。
 */
export function useThreadHostSlot(registry: ThreadHostRegistry, keys: readonly string[]) {
  const ref = useRef<HTMLDivElement>(null);
  const signature = keys.join(KEY_SEPARATOR);

  useLayoutEffect(() => {
    const slot = ref.current;
    if (slot) registry.place(slot, signature ? signature.split(KEY_SEPARATOR) : []);
  }, [registry, signature]);

  useLayoutEffect(() => {
    const slot = ref.current;
    return () => {
      if (!slot) return;
      for (const child of [...slot.children]) {
        if (child instanceof HTMLElement) registry.park(child);
      }
    };
  }, [registry]);

  return ref;
}
