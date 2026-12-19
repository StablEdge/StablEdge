/**
 * 选择弹窗里「系统弹框选」的那部分（Linux Wayland）：点按钮弹系统框、收下选中的画面、
 * 取它的第一帧当缩略图；关窗时把这次新开、最后没选上的画面流关掉并忘掉。
 */
import { useEffect, useRef, useState } from "react";
import { CMD } from "../../platform/commands";
import { LINUX_CMD } from "../../platform/linuxCommands";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import type { VisualKind } from "./focusCapabilities";
import { FOCUS_PORTAL_CANCELLED, releasePortal } from "./focusPortal";
import { useFocusStore } from "./focusStore";
import { isPortalCandidate, portalCandidate, type FocusCandidate } from "./focusTargets";

const PREVIEW_WIDTH = 320;
/** 流刚开时可能还没有第一帧，隔一会儿再取一次。 */
const PREVIEW_RETRY_MS = 800;

async function fetchPreview(candidate: FocusCandidate): Promise<string | null> {
  try {
    return await invokeCmd(CMD.FOCUS_PREVIEW, {
      target: candidate.target,
      maxWidth: PREVIEW_WIDTH,
    });
  } catch (error) {
    logger.debug("focus portal preview unavailable:", error);
    return null;
  }
}

async function loadPreview(candidate: FocusCandidate): Promise<void> {
  let url = await fetchPreview(candidate);
  if (!url) {
    await new Promise((resolve) => setTimeout(resolve, PREVIEW_RETRY_MS));
    url = await fetchPreview(candidate);
  }
  useFocusStore.setState((s) => ({ previews: { ...s.previews, [candidate.key]: url } }));
}

/** 这次新开、不在 `keptKeys` 里的关掉并忘掉，然后清空登记。 */
function settleOpened(opened: { current: FocusCandidate[] }, keptKeys: readonly string[]) {
  for (const candidate of opened.current) {
    if (!keptKeys.includes(candidate.key)) void releasePortal(candidate, true);
  }
  opened.current = [];
}

export interface PortalPicks {
  /** 上次选好的加上这次新选的。 */
  picks: FocusCandidate[];
  /** 系统框正开着。 */
  busy: boolean;
  /** 上一次没选成（不含用户取消）。 */
  failed: boolean;
  /** 弹系统框；选好了返回那一项，取消或失败返回 `null`。 */
  select: (kind: VisualKind) => Promise<FocusCandidate | null>;
  /** 关窗时调：撤掉还开着的系统框；这次新开、不在 `keptKeys` 里的关掉并忘掉。 */
  settle: (keptKeys: readonly string[]) => void;
}

export function usePortalPicks(initial: readonly FocusCandidate[]): PortalPicks {
  const [picks, setPicks] = useState(() => initial.filter(isPortalCandidate));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const opened = useRef<FocusCandidate[]>([]);
  /** 弹窗已经关了（确定、取消或卸掉）：这之后才选好的画面没人要。 */
  const closed = useRef(false);
  const pending = useRef(0);

  const close = (keptKeys: readonly string[]) => {
    closed.current = true;
    // 系统框还开着就撤掉；撤不掉、用户照样选完的，由 `select` 收到后关掉。
    if (pending.current > 0) {
      void invokeCmd(LINUX_CMD.FOCUS_PORTAL_CANCEL).catch((error: unknown) =>
        logger.warn("focus portal cancel failed:", error),
      );
    }
    settleOpened(opened, keptKeys);
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  // 弹窗被直接卸掉（没走确定、取消）时也别留下开着的流。挂上时复位：开发模式下
  // StrictMode 会先卸一次再挂。
  useEffect(() => {
    closed.current = false;
    return () => closeRef.current([]);
  }, []);

  const select = async (kind: VisualKind): Promise<FocusCandidate | null> => {
    setBusy(true);
    setFailed(false);
    pending.current += 1;
    try {
      const picked = await invokeCmd(LINUX_CMD.FOCUS_PORTAL_SELECT, {
        monitor: kind === "display",
        window: kind === "window",
      });
      const candidate = portalCandidate(picked);
      if (closed.current) {
        void releasePortal(candidate, true);
        return null;
      }
      opened.current.push(candidate);
      setPicks((list) => [...list.filter((c) => c.key !== candidate.key), candidate]);
      void loadPreview(candidate);
      return candidate;
    } catch (error) {
      if (!(CommandError.is(error) && error.code === FOCUS_PORTAL_CANCELLED)) {
        logger.warn("focus portal select failed:", error);
        setFailed(true);
      }
      return null;
    } finally {
      pending.current -= 1;
      setBusy(false);
    }
  };

  return { picks, busy, failed, select, settle: close };
}
