/**
 * 脚本 frame（跨源、在跑脚本）的文字选区：宿主读不到它的 DOM，只认 bridge.js 报来的 `selection`
 * 消息（`useBridgeSelection` 已做 origin + source 校验并夹好坐标），换算成浮条快照。
 */
import { useMemo, type RefObject } from "react";
import { useBridgeSelection } from "../html-script-preview/useBridgeSelection";
import { scriptFrameSnapshot, type HtmlSelectionSnapshot } from "./frameSelection";

export function useScriptFrameSelection(
  frameRef: RefObject<HTMLIFrameElement | null>,
  origin: string | null,
  enabled: boolean,
): HtmlSelectionSnapshot | null {
  const selection = useBridgeSelection(frameRef, origin, enabled);
  return useMemo(() => {
    const frame = frameRef.current;
    return selection && frame ? scriptFrameSnapshot(selection, frame) : null;
  }, [frameRef, selection]);
}
