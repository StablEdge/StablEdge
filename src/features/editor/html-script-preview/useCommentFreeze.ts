/**
 * 评论时冻结（Q5）：进入注释模式时请脚本页把当前 DOM 序列化发回来（canvas 转图片、表单值、
 * 同源图片转 data URL、样式表展开，见 bridge.js），放进宿主现有的同源静态 iframe，注释层一行不改
 * 照常点选、截图。退出注释模式后丢掉快照，回到活页面。
 *
 * 快照是页面数据、不可信：只进 sandbox 为 `allow-same-origin`（不跑脚本）的静态 iframe，
 * 与现在的静态预览渲染页面 HTML 是同一个口径。快照迟迟不来、或页面报错时按静态内容评论。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { postToPreview, type BridgeInbound, type ScrollPoint } from "./bridgeProtocol";
import { FREEZE_TIMEOUT_MS } from "./constants";
import { usePreviewBridge } from "./usePreviewBridge";

export const FREEZE_STATUS = {
  NONE: "none",
  FREEZING: "freezing",
  FROZEN: "frozen",
  FAILED: "failed",
} as const;
export type FreezeStatus = (typeof FREEZE_STATUS)[keyof typeof FREEZE_STATUS];

export interface CommentFreeze {
  status: FreezeStatus;
  /** 冻结快照（只在 frozen 时有）。 */
  html: string | null;
  scroll: ScrollPoint | null;
  /** 没能截下来、显示为空白的画布数（WebGL 未开 preserveDrawingBuffer 等）。 */
  blankCanvases: number;
}

const NONE: CommentFreeze = {
  status: FREEZE_STATUS.NONE,
  html: null,
  scroll: null,
  blankCanvases: 0,
};

let requestSeq = 0;

/**
 * @param live 脚本页正在显示（会话就绪、开着运行脚本）。
 * @param annotating 注释模式开着。
 */
export function useCommentFreeze(
  frameRef: RefObject<HTMLIFrameElement | null>,
  origin: string | null,
  live: boolean,
  annotating: boolean,
): CommentFreeze {
  const [state, setState] = useState<CommentFreeze>(NONE);
  const requestRef = useRef<string | null>(null);

  useEffect(() => {
    if (!annotating || !live || !origin) {
      requestRef.current = null;
      setState(NONE);
      return;
    }
    requestSeq += 1;
    const requestId = `freeze-${requestSeq}`;
    requestRef.current = requestId;
    setState({ ...NONE, status: FREEZE_STATUS.FREEZING });
    postToPreview(frameRef.current?.contentWindow, origin, { type: "snapshot-request", requestId });
    const timer = setTimeout(() => {
      if (requestRef.current !== requestId) return;
      requestRef.current = null;
      setState({ ...NONE, status: FREEZE_STATUS.FAILED });
    }, FREEZE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [annotating, live, origin, frameRef]);

  const onMessage = useCallback((message: BridgeInbound) => {
    if (message.type !== "snapshot" && message.type !== "snapshot-error") return;
    if (requestRef.current === null || message.requestId !== requestRef.current) return;
    requestRef.current = null;
    if (message.type === "snapshot-error") {
      setState({ ...NONE, status: FREEZE_STATUS.FAILED });
      return;
    }
    setState({
      status: FREEZE_STATUS.FROZEN,
      html: message.html,
      scroll: message.scroll,
      blankCanvases: message.blankCanvases,
    });
  }, []);
  usePreviewBridge(frameRef, annotating ? origin : null, onMessage);

  return state;
}
