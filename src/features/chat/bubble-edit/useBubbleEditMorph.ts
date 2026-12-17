/**
 * 已发送气泡进出编辑态的过渡（方案 D）。编辑会话（useBubbleEditSession）只管「是否在编辑」，
 * 这里多管一个「正在退出」：退出补间期间继续渲染编辑态的 DOM，补间结束才换回常态正文。
 *
 * - 进入：点击时（capture）量常态外框的起点和位置，提交后在 layout effect 里补间到编辑态。
 *   聚焦、放光标仍由编辑会话在同一次提交里立即做，不等补间，期间打的字不会丢。
 * - 退出：编辑区立即不可编辑、失焦；从当前帧的计算值补间回进入时量的常态快照。
 * - 没有 Element.animate（jsdom）或开了减少动态效果：直接切换；能钉外框时仍补一次位置。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import {
  anchorFor,
  canMorph,
  keepOnce,
  snapExitStart,
  snapFrame,
  startEnter,
  startExit,
  type MorphParts,
  type AnchorSpot,
  type MorphRun,
} from "./bubbleEditMorph";
import { BUBBLE_EDIT_CAPTURE_STALE_MS } from "./constants";

type Ref = React.RefObject<HTMLDivElement | null>;

interface BubbleEditMorphOptions {
  editing: boolean;
  frameRef: Ref;
  headerRef: Ref;
  barRef: Ref;
  columnRef: Ref;
  editRef: Ref;
}

export interface BubbleEditMorph {
  /** 编辑中或正在退出：都渲染编辑态的 DOM。 */
  showEdit: boolean;
  leaving: boolean;
  /** 点击进入编辑前调用：量常态外框（之后是否真的进入由编辑会话决定）。 */
  capture: () => void;
}

interface Captured {
  from: Keyframe;
  anchor: AnchorSpot | null;
  at: number;
}

export function useBubbleEditMorph({
  editing,
  frameRef,
  headerRef,
  barRef,
  columnRef,
  editRef,
}: BubbleEditMorphOptions): BubbleEditMorph {
  const [leaving, setLeaving] = useState(false);
  const [seenEditing, setSeenEditing] = useState(editing);
  // 渲染期间就切到「正在退出」，编辑态的 DOM 一帧都不卸载。
  if (seenEditing !== editing) {
    setSeenEditing(editing);
    setLeaving(!editing && canMorph());
  }
  const capturedRef = useRef<Captured | null>(null);
  /** 本次编辑进入前的常态外框，退出补间的终点。 */
  const normalRef = useRef<Keyframe | null>(null);
  const runRef = useRef<MorphRun | null>(null);
  const wasEditingRef = useRef(editing);
  const wasLeavingRef = useRef(false);

  const parts = useCallback((): MorphParts | null => {
    const frame = frameRef.current;
    if (!frame) return null;
    return {
      frame,
      header: headerRef.current,
      bar: barRef.current,
      column: columnRef.current,
    };
  }, [barRef, columnRef, frameRef, headerRef]);

  const stopRun = useCallback(() => {
    const run = runRef.current;
    runRef.current = null;
    if (!run) return;
    for (const animation of run.animations) animation.cancel();
    run.release();
  }, []);

  const capture = useCallback(() => {
    const frame = frameRef.current;
    if (!frame || editing) return;
    capturedRef.current = {
      from: snapFrame(frame),
      anchor: anchorFor(frame, true),
      at: performance.now(),
    };
  }, [editing, frameRef]);

  useLayoutEffect(() => {
    const entered = editing && !wasEditingRef.current;
    wasEditingRef.current = editing;
    const fresh = capturedRef.current;
    capturedRef.current = null;
    const stale = !fresh || performance.now() - fresh.at > BUBBLE_EDIT_CAPTURE_STALE_MS;
    const captured = stale ? null : fresh;
    const current = parts();
    if (!entered) return;
    // 退出补间中途又进入：先撤掉停在退出终点的补间。
    stopRun();
    normalRef.current = captured?.from ?? null;
    if (!captured || !current) return;
    if (!canMorph()) {
      keepOnce(captured.anchor, current.frame);
      return;
    }
    const run = startEnter(current, captured.from, captured.anchor);
    runRef.current = run;
    void run.finished.then(() => {
      if (runRef.current !== run) return;
      runRef.current = null;
      run.release();
    });
  }, [editing, parts, stopRun]);

  useLayoutEffect(() => {
    const started = leaving && !wasLeavingRef.current;
    const ended = !leaving && wasLeavingRef.current;
    wasLeavingRef.current = leaving;
    const current = parts();
    if (ended) {
      // 常态 DOM 已提交：撤掉保持在终点的补间，绘制前完成，不闪。
      stopRun();
      return;
    }
    if (!started) return;
    const to = normalRef.current;
    if (!current || !to) {
      setLeaving(false);
      return;
    }
    // 失焦之前量起点：失焦会让底色从聚焦档掉回常态档。
    const start = snapExitStart(current);
    const editable = editRef.current;
    editable?.setAttribute("contenteditable", "false");
    editable?.blur();
    stopRun();
    const run = startExit(current, start, to, anchorFor(current.frame, false));
    runRef.current = run;
    void run.finished.then(() => {
      if (runRef.current === run) setLeaving(false);
    });
  }, [editRef, leaving, parts, stopRun]);

  useEffect(() => stopRun, [stopRun]);

  return { showEdit: editing || leaving, leaving, capture };
}
