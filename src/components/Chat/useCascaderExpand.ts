import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import {
  PREF_KEY_CHAT_MODEL_PICKER_EXPAND,
  parseModelPickerExpand,
  type ModelPickerExpand,
} from "../Layout/layoutPrefs";
import { useUiPreferences } from "../../stores/uiPreferencesStore";

/** 指针正朝第二列移动时，先等这么久再认定用户停在了这一家（毫秒）。 */
export const CASCADER_AIM_DELAY_MS = 250;
/** 三角区上下各放宽的像素，吸收手抖（与 jQuery menu-aim 的缺省值一致）。 */
const AIM_TOLERANCE_PX = 75;
/** 记最近几个指针位置；三角区从最早那个点算起，比只看上一帧稳。 */
const TRACKED_POINTS = 3;

export interface Point {
  x: number;
  y: number;
}

/** 第二列左边缘：只用到 left / top / bottom。 */
export type SubmenuEdge = Pick<DOMRect, "left" | "top" | "bottom">;

const slope = (a: Point, b: Point) => (b.y - a.y) / (b.x - a.x);

/**
 * 三角区判定（menu-aim）：从 `prev` 移到 `loc` 的方向是否落在「`loc` → 第二列左上角、左下角」
 * 张开的三角里。是 → 用户正斜着奔向第二列，路过的类目不该切走。
 *
 * 判法：相对左上角的斜率变小、相对左下角的斜率变大，说明指针在往两个角之间收拢。
 * 指针已在第二列左边缘右侧、或没有上一个点时不算。
 */
export function isAimingAtSubmenu(prev: Point | undefined, loc: Point, edge: SubmenuEdge): boolean {
  if (!prev || loc.x >= edge.left || prev.x >= edge.left) return false;
  const upper = { x: edge.left, y: edge.top - AIM_TOLERANCE_PX };
  const lower = { x: edge.left, y: edge.bottom + AIM_TOLERANCE_PX };
  return slope(loc, upper) < slope(prev, upper) && slope(loc, lower) > slope(prev, lower);
}

/** 当前展开方式（ui_pref `chat.modelPickerExpand`，缺省悬停）。 */
export function useModelPickerExpand(): ModelPickerExpand {
  return useUiPreferences((s) =>
    parseModelPickerExpand(s.values[PREF_KEY_CHAT_MODEL_PICKER_EXPAND]),
  );
}

/**
 * 模型级联第一列（厂商）的展开方式（Q-283）。
 *
 * - 点击展开（`click`）：保持 Q356 的「悬停只预览、点了才固定」，见 `useCascaderPreview`。
 * - 悬停展开（`hover`，缺省）：指针进入厂商行就切过去并固定（等于点了它），不用点。
 *   为了不误触（Q356 当初改成点击的理由：斜着往第二列移动时路过别家，第二列被换掉），
 *   进入行时先做三角区判定：正朝第二列去就推迟 {@link CASCADER_AIM_DELAY_MS} 再判一次，
 *   这期间指针停下或掉头才切；离开第一列（进了第二列）就作废，保持原来那家。
 */
export function useCascaderExpand(
  open: boolean,
  preview: { hoverCompany: (name: string) => void; pickCompany: (name: string) => void },
) {
  const mode = useModelPickerExpand();
  const hoverMode = mode === "hover";
  const modelsColumnRef = useRef<HTMLDivElement | null>(null);
  const points = useRef<Point[]>([]);
  const lastDelayPoint = useRef<Point | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { hoverCompany, pickCompany } = preview;

  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    lastDelayPoint.current = null;
  }, []);

  useEffect(() => {
    if (!open || !hoverMode) cancel();
    return cancel;
  }, [open, hoverMode, cancel]);

  const track = useCallback((e: ReactMouseEvent) => {
    points.current = [...points.current, { x: e.clientX, y: e.clientY }].slice(-TRACKED_POINTS);
  }, []);

  /** 现在切还是再等一会儿；停在上次推迟时的位置不动就不再等。 */
  const needsDelay = useCallback((): boolean => {
    const loc = points.current[points.current.length - 1];
    const edge = modelsColumnRef.current?.getBoundingClientRect();
    if (!loc || !edge) return false;
    const still = lastDelayPoint.current;
    if (still && still.x === loc.x && still.y === loc.y) return false;
    if (!isAimingAtSubmenu(points.current[0], loc, edge)) return false;
    lastDelayPoint.current = loc;
    return true;
  }, []);

  const attempt = useCallback(
    (name: string) => {
      timer.current = null;
      if (needsDelay()) {
        timer.current = setTimeout(() => attempt(name), CASCADER_AIM_DELAY_MS);
        return;
      }
      lastDelayPoint.current = null;
      pickCompany(name);
    },
    [needsDelay, pickCompany],
  );

  const enterCompany = useCallback(
    (name: string, e: ReactMouseEvent) => {
      if (!hoverMode) {
        hoverCompany(name);
        return;
      }
      track(e);
      cancel();
      attempt(name);
    },
    [hoverMode, hoverCompany, track, cancel, attempt],
  );

  return {
    mode,
    modelsColumnRef,
    enterCompany,
    /** 挂在第一列容器上：记指针轨迹；离开第一列时作废还没生效的切换。 */
    companyColumnProps: hoverMode ? { onMouseMove: track, onMouseLeave: cancel } : {},
  };
}
