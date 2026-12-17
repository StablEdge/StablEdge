/**
 * 注释层把自己的两种状态报给宿主预览：
 * - held：截图中或评论框打开，预览应暂缓替换文档；
 * - active：注释模式开 / 关（脚本预览据此在活页面与可点选的静态画面之间切换）。
 *
 * 回调放在 ref 里：宿主每次渲染给新闭包也不会重复上报，只在值变化（和挂载）时报一次。
 */
import { useEffect, useRef } from "react";

export interface LayerReportCallbacks {
  onHoldRefresh?: (held: boolean) => void;
  onActiveChange?: (active: boolean) => void;
}

export function useLayerReports(
  held: boolean,
  active: boolean,
  callbacks: LayerReportCallbacks,
): void {
  const ref = useRef(callbacks);
  ref.current = callbacks;
  useEffect(() => {
    ref.current.onHoldRefresh?.(held);
  }, [held]);
  useEffect(() => {
    ref.current.onActiveChange?.(active);
  }, [active]);
}
