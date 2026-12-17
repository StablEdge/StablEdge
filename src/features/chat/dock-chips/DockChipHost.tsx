import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import { DENSITY_FIXED_CLASS } from "../../../shared/theme/constants";
import type { DockChipKind } from "./constants";
import { DockHostContext, type DockHostContextValue } from "./dockHostContext";
import {
  computeDockLayout,
  EMPTY_METRICS,
  type DockChipMetrics,
  type DockEntry,
} from "./dockLayout";

export interface DockChipHostProps {
  children: ReactNode;
}

type Registry = Partial<Record<DockChipKind, DockEntry>>;

/** 全局同一时间只开一个泡泡：分栏里有多个停靠条时，打开新的先关掉别处那个。 */
let closeActiveBubble: (() => void) | null = null;

function sameMetrics(a: DockChipMetrics, b: DockChipMetrics): boolean {
  return (
    a.action === b.action &&
    a.segments.length === b.segments.length &&
    a.segments.every((width, i) => width === b.segments[i] && a.secondary[i] === b.secondary[i])
  );
}

/**
 * 停靠条宽度。拖分栏手柄时要和输入框同一帧变宽：RO 回调在绘制前跑，里面 flushSync 当帧提交，
 * 并关掉这一次的伸缩过渡。RO 看的是整个内容盒，胶囊增减换行只改高度也会回调，宽度没变就不动，
 * 免得误关增减胶囊时的过渡。
 */
function useHostWidth(
  ref: RefObject<HTMLDivElement | null>,
  setAnimate: Dispatch<SetStateAction<boolean>>,
): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let last = el.clientWidth;
    setWidth(last);
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => {
      const next = el.clientWidth;
      if (next === last) return;
      last = next;
      flushSync(() => {
        setWidth(next);
        setAnimate(false);
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, setAnimate]);
  return width;
}

/**
 * 输入框上方的停靠条：各行组件渲染的胶囊在这里登记，按优先级排序、每 4 个一行，
 * 位置由这里算好再交回胶囊（绝对定位，DOM 顺序不重要）。没有胶囊时整块不占位。
 */
export function DockChipHost({ children }: DockChipHostProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [animate, setAnimate] = useState(true);
  const width = useHostWidth(hostRef, setAnimate);
  const orderRef = useRef(0);
  const [registry, setRegistry] = useState<Registry>({});
  const [hoverKind, setHoverKind] = useState<DockChipKind | null>(null);
  const [openKind, setOpenKind] = useState<DockChipKind | null>(null);
  const openRef = useRef<DockChipKind | null>(null);
  useLayoutEffect(() => {
    openRef.current = openKind;
  }, [openKind]);

  const closeSelf = useCallback(() => {
    setOpenKind(null);
    setHoverKind(null);
  }, []);

  // 悬停、开合、胶囊增减和内容变化都仍走 180ms 伸缩过渡。
  const register = useCallback((kind: DockChipKind) => {
    setAnimate(true);
    setRegistry((prev) => {
      if (prev[kind]) return prev;
      orderRef.current += 1;
      return { ...prev, [kind]: { kind, order: orderRef.current, metrics: EMPTY_METRICS } };
    });
  }, []);
  const unregister = useCallback((kind: DockChipKind) => {
    setAnimate(true);
    setRegistry((prev) => {
      if (!prev[kind]) return prev;
      const next = { ...prev };
      delete next[kind];
      return next;
    });
    setOpenKind((prev) => (prev === kind ? null : prev));
    setHoverKind((prev) => (prev === kind ? null : prev));
  }, []);
  const setReserved = useCallback((kind: DockChipKind, reserved: boolean) => {
    setAnimate(true);
    setRegistry((prev) => {
      const entry = prev[kind];
      if (!entry || Boolean(entry.reserved) === reserved) return prev;
      return { ...prev, [kind]: { ...entry, reserved } };
    });
  }, []);
  const report = useCallback((kind: DockChipKind, metrics: DockChipMetrics) => {
    setAnimate(true);
    setRegistry((prev) => {
      const entry = prev[kind];
      if (!entry || sameMetrics(entry.metrics, metrics)) return prev;
      return { ...prev, [kind]: { ...entry, metrics } };
    });
  }, []);
  // 泡泡打开期间不响应其他悬停，打开的那个保持拉长。
  const setHover = useCallback((kind: DockChipKind | null) => {
    if (openRef.current) return;
    setAnimate(true);
    setHoverKind(kind);
  }, []);
  const setOpen = useCallback(
    (kind: DockChipKind | null) => {
      setAnimate(true);
      if (kind) {
        if (closeActiveBubble && closeActiveBubble !== closeSelf) closeActiveBubble();
        closeActiveBubble = closeSelf;
        setOpenKind(kind);
        setHoverKind(kind);
        return;
      }
      if (closeActiveBubble === closeSelf) closeActiveBubble = null;
      closeSelf();
    },
    [closeSelf],
  );
  useLayoutEffect(
    () => () => {
      if (closeActiveBubble === closeSelf) closeActiveBubble = null;
    },
    [closeSelf],
  );

  const entries = useMemo(
    () => Object.values(registry).filter((entry): entry is DockEntry => Boolean(entry)),
    [registry],
  );
  const measured = width > 0;
  const layout = useMemo(
    () => computeDockLayout(width, entries, openKind ?? hoverKind, openKind),
    [width, entries, openKind, hoverKind],
  );
  const slotOf = useCallback(
    (kind: DockChipKind) => (measured ? layout.slots[kind] : undefined),
    [layout, measured],
  );

  const value = useMemo<DockHostContextValue>(
    () => ({
      hostRef,
      width,
      animate,
      openKind,
      register,
      unregister,
      setReserved,
      report,
      slotOf,
      setHover,
      setOpen,
    }),
    [
      width,
      animate,
      openKind,
      register,
      unregister,
      setReserved,
      report,
      slotOf,
      setHover,
      setOpen,
    ],
  );

  return (
    <DockHostContext.Provider value={value}>
      <div
        ref={hostRef}
        data-testid="composer-dock"
        className={`${DENSITY_FIXED_CLASS} relative z-20 empty:hidden ${measured ? "" : "space-y-1.5"}`}
        style={measured ? { height: layout.height } : undefined}
        onMouseLeave={() => setHover(null)}
      >
        {children}
      </div>
    </DockHostContext.Provider>
  );
}
