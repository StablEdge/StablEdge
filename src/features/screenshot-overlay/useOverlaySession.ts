/**
 * 框选窗口与宿主会话的往来：握手 → 取冻结帧画到底层画布 → 报 ready；收 `overlay_active`
 * 判断本屏是否被别的屏抢先认领；认领、提交、取消。
 *
 * 宿主报 SCREENSHOT_SESSION_NOT_FOUND（会话已结束，迟到的调用）时直接关窗。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { logger } from "../../platform/log";
import {
  listenScreenshotEvent,
  screenshotOverlayBootstrap,
  screenshotOverlayCancel,
  screenshotOverlayClaim,
  screenshotOverlayCommit,
  screenshotOverlayFrame,
  screenshotOverlayReady,
  type ScreenshotOverlayBootstrap,
} from "../../platform/screenshot";
import { copyPngToClipboard } from "./clipboard";
import { blobToBytes } from "./exportSelection";
import { frameToImageData, paintFrame } from "./frame";

const LOG_TAG = "[screenshot-overlay]";

export type OverlayStatus = "loading" | "ready" | "failed";

export interface OverlaySession {
  status: OverlayStatus;
  boot: ScreenshotOverlayBootstrap | null;
  frame: ImageData | null;
  /** 别的屏已认领选区：本屏整屏更暗、不响应拉框。 */
  inactive: boolean;
  /** 正在提交 / 取消，按钮先禁用。 */
  busy: boolean;
  /** 最近一次提交失败（可再点完成或取消）。 */
  commitFailed: boolean;
  claim: () => void;
  cancel: () => void;
  /** 生成 PNG → 先复制到剪贴板（失败不挡）→ 再把原始字节交给宿主。 */
  commit: (producePng: () => Promise<Blob>) => Promise<void>;
}

function isSessionGone(error: unknown): boolean {
  return CommandError.is(error) && error.code === ERROR_CODE.SCREENSHOT_SESSION_NOT_FOUND;
}

/** 会话已不在：窗口留着也没用，直接关。宿主收尾时也会销毁框选窗口，这里是兜底。 */
function closeOverlayWindow(): void {
  window.close();
}

export function useOverlaySession(canvasRef: RefObject<HTMLCanvasElement | null>): OverlaySession {
  const [status, setStatus] = useState<OverlayStatus>("loading");
  const [boot, setBoot] = useState<ScreenshotOverlayBootstrap | null>(null);
  const [frame, setFrame] = useState<ImageData | null>(null);
  const [inactive, setInactive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [commitFailed, setCommitFailed] = useState(false);
  // StrictMode 下 effect 会跑两遍：握手只做一次，认领只报一次，结果只交一次。
  const started = useRef(false);
  const claimed = useRef(false);
  const settled = useRef(false);
  const bootRef = useRef<ScreenshotOverlayBootstrap | null>(null);
  const inactiveRef = useRef(false);

  const cancel = useCallback(() => {
    if (settled.current) return;
    settled.current = true;
    setBusy(true);
    screenshotOverlayCancel()
      .catch((error: unknown) => {
        if (isSessionGone(error)) {
          closeOverlayWindow();
          return;
        }
        logger.warn(`${LOG_TAG} cancel failed`, error);
        settled.current = false;
      })
      .finally(() => setBusy(false));
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listenScreenshotEvent((event) => {
      if (event.kind !== "overlay_active") return;
      const current = bootRef.current;
      if (!current || event.session_id !== current.session_id) return;
      const other = event.monitor_index !== current.monitor_index;
      inactiveRef.current = other;
      setInactive(other);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error: unknown) => logger.warn(`${LOG_TAG} listen failed`, error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const info = await screenshotOverlayBootstrap();
        const bytes = await screenshotOverlayFrame();
        const image = frameToImageData(bytes, info.physical.width, info.physical.height);
        const canvas = canvasRef.current;
        if (!canvas) throw new Error("base canvas not mounted");
        paintFrame(canvas, image);
        bootRef.current = info;
        setBoot(info);
        setFrame(image);
        setStatus("ready");
        await screenshotOverlayReady();
      } catch (error) {
        setStatus("failed");
        if (isSessionGone(error)) {
          closeOverlayWindow();
          return;
        }
        logger.warn(`${LOG_TAG} bootstrap failed`, error);
        cancel();
      }
    })();
  }, [canvasRef, cancel]);

  const claim = useCallback(() => {
    if (claimed.current || inactiveRef.current || settled.current) return;
    claimed.current = true;
    screenshotOverlayClaim().catch((error: unknown) => {
      if (isSessionGone(error)) {
        closeOverlayWindow();
        return;
      }
      logger.warn(`${LOG_TAG} claim failed`, error);
    });
  }, []);

  const commit = useCallback(async (producePng: () => Promise<Blob>) => {
    if (settled.current) return;
    settled.current = true;
    setBusy(true);
    setCommitFailed(false);
    try {
      const png = await producePng();
      // 复制失败（含意外抛错）只记日志，照样提交。
      await copyPngToClipboard(png).catch((error: unknown) => {
        logger.warn(`${LOG_TAG} copy to clipboard threw`, error);
        return false;
      });
      await screenshotOverlayCommit(await blobToBytes(png));
    } catch (error) {
      if (isSessionGone(error)) {
        closeOverlayWindow();
        return;
      }
      logger.warn(`${LOG_TAG} commit failed`, error);
      settled.current = false;
      setCommitFailed(true);
    } finally {
      setBusy(false);
    }
  }, []);

  return { status, boot, frame, inactive, busy, commitFailed, claim, cancel, commit };
}
