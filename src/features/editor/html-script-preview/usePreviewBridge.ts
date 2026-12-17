/**
 * 收脚本预览 iframe 的桥消息（协议与信任边界见 `bridgeProtocol.ts`）。
 *
 * 处理函数放在 ref 里：调用方每次渲染给新闭包也不会反复挂卸监听。
 */
import { useEffect, useRef, type RefObject } from "react";
import { acceptBridgeEvent, type BridgeInbound } from "./bridgeProtocol";

export function usePreviewBridge(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  origin: string | null,
  onMessage: (message: BridgeInbound) => void,
): void {
  const handlerRef = useRef(onMessage);
  handlerRef.current = onMessage;

  useEffect(() => {
    if (!origin) return;
    const listener = (event: MessageEvent) => {
      const message = acceptBridgeEvent(event, origin, iframeRef.current?.contentWindow);
      if (message) handlerRef.current(message);
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [iframeRef, origin]);
}
