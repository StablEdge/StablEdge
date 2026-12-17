/**
 * 脚本预览页里的文字选区（bridge.js 的 `selection` 消息），给「选中文字弹工具条」用。
 *
 * 消息是页面数据、不可信：走 usePreviewBridge 的 origin + event.source 双校验，再把 rect 夹进
 * iframe 的 clientWidth / clientHeight，页面谎报的坐标也画不到 iframe 外面。
 *
 * 每收到一条有效选区就返回一个新对象，调用方按对象身份判断是不是新选区。
 * 页面清空选区、滚动、`enabled` 变 false 或 origin 变化时返回 null。
 */
import { useCallback, useEffect, useState, type RefObject } from "react";
import type { BridgeInbound, FrameRect, ScrollPoint } from "./bridgeProtocol";
import { usePreviewBridge } from "./usePreviewBridge";

export interface BridgeSelection {
  text: string;
  /** iframe 视口 CSS 像素，已夹在 iframe 尺寸内。 */
  rect: FrameRect;
  anchorSelector: string;
  /** 选中时页面的 scrollX / scrollY，宿主据此换算页面坐标。 */
  scroll: ScrollPoint;
}

interface Held {
  origin: string;
  selection: BridgeSelection;
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, 0), max);
}

function clampRect(rect: FrameRect, width: number, height: number): FrameRect {
  return {
    left: clamp(rect.left, width),
    top: clamp(rect.top, height),
    right: clamp(rect.right, width),
    bottom: clamp(rect.bottom, height),
  };
}

export function useBridgeSelection(
  frameRef: RefObject<HTMLIFrameElement | null>,
  origin: string | null,
  enabled: boolean,
): BridgeSelection | null {
  const [held, setHeld] = useState<Held | null>(null);
  const listenOrigin = enabled ? origin : null;

  const onMessage = useCallback(
    (message: BridgeInbound) => {
      if (!listenOrigin) return;
      if (message.type === "scroll") {
        setHeld(null);
        return;
      }
      if (message.type !== "selection") return;
      const frame = frameRef.current;
      if (!message.text || !message.rect || !frame) {
        setHeld(null);
        return;
      }
      setHeld({
        origin: listenOrigin,
        selection: {
          text: message.text,
          rect: clampRect(message.rect, frame.clientWidth, frame.clientHeight),
          anchorSelector: message.anchorSelector,
          scroll: message.scroll,
        },
      });
    },
    [frameRef, listenOrigin],
  );
  usePreviewBridge(frameRef, listenOrigin, onMessage);

  // 关掉再打开（origin 不变）时也不该恢复旧选区。
  useEffect(() => {
    setHeld(null);
  }, [listenOrigin]);

  // 关掉或换了会话：旧选区当帧就作废（不等 effect，避免闪一帧旧工具条）。
  if (!held || !listenOrigin || held.origin !== listenOrigin) return null;
  return held.selection;
}
