/**
 * 加载画面宿主：`active` 为真时显示 `StartupSplash`。变假以后不立刻走，要等两件事都满足才
 * SPLASH_LEAVE_MS 淡出后卸载（用户 11-22：「还没加载完就进入了，至少要在 LOGO 闪烁页面等 2s」）：
 * 1. 标志已落版（首次启动完整动画走完进流光；登录后的等待流光开始；减少动态效果时标志淡入完）；
 * 2. 落版后已停够 SPLASH_MIN_HOLD_MS。
 * 就绪早就等够再走，就绪晚就一直流光、就绪了马上走。没满足之前主界面在下面照常渲染，被盖住；
 * 淡出期间 pointer-events: none，不挡操作。`minHold={false}` 时不等这两件事，等待一结束就淡出
 * （退出登录：用户 11-22 定「清理完就走」）。
 *
 * 同一个实例跨等待状态：等待之间切换（连服务器 → 启动 sidecar → 读配置 …）不重来；
 * 停留期间又回到等待（WAITING → AUTH → WAITING）就继续用这一个；淡出途中又回到等待，
 * 撤掉淡出、原样淡回来，也不重新走动画。只有完全卸载后的下一次等待才新建（届时是登录后形态）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSplashLoginTheme } from "../theme/login/useSplashLoginTheme";
import {
  SPLASH_LEAVE_MS,
  SPLASH_MIN_HOLD_MS,
  SPLASH_MODE,
  SPLASH_SETTLE_FALLBACK_MS,
  type SplashMode,
} from "./splashConstants";
import type { SplashStatusKey } from "./splashDemand";
import { installSplashDevReplay, SPLASH_REPLAY_KIND } from "./splashDevReplay";
import { markSplashIntroStarted, prefersReducedMotion, resolveSplashMode } from "./splashSession";
import { StartupSplash } from "./StartupSplash";
import { ThemedSplash } from "./ThemedSplash";

type SplashView = {
  mode: SplashMode;
  key: number;
  leaving: boolean;
  /** dev 重播：不跟随 active，由重播入口自己淡出。 */
  replay: boolean;
  /** 标志已落版。 */
  settled: boolean;
  /** 落版后已停够最短停留。 */
  held: boolean;
};

export type StartupSplashHostProps = {
  /** 当前是否处在加载等待里。 */
  active: boolean;
  /** 等待结束后是否要等落版并停够 SPLASH_MIN_HOLD_MS 再淡出；为 false 时一结束就淡出。默认 true。 */
  minHold?: boolean;
  /** 读屏句，透传给 StartupSplash。 */
  statusKey?: SplashStatusKey;
  /** 跟设备级登录页主题（主窗口的 AppSplashLayer 开）：最多等 300 ms，见 useSplashLoginTheme。默认不跟。 */
  loginTheme?: boolean;
};

function freshView(key: number, mode: SplashMode, replay: boolean): SplashView {
  return { mode, key, leaving: false, replay, settled: false, held: false };
}

export function StartupSplashHost({
  active,
  minHold = true,
  statusKey,
  loginTheme = false,
}: StartupSplashHostProps) {
  const keyRef = useRef(0);
  const [view, setView] = useState<SplashView | null>(() =>
    active ? freshView(0, resolveSplashMode(prefersReducedMotion()), false) : null,
  );
  const viewKey = view?.key;
  const settled = view?.settled ?? false;
  const held = view?.held ?? false;

  useEffect(() => {
    if (!active) return;
    setView((v) => {
      if (v && !v.replay) return v.leaving ? { ...v, leaving: false } : v;
      return freshView(++keyRef.current, resolveSplashMode(prefersReducedMotion()), false);
    });
  }, [active]);

  const mayLeave = !active && (held || !minHold);
  useEffect(() => {
    if (!mayLeave) return;
    setView((v) => (v && !v.replay && !v.leaving ? { ...v, leaving: true } : v));
  }, [mayLeave, viewKey]);

  const onSettled = useCallback(() => {
    setView((v) => (v && !v.settled ? { ...v, settled: true } : v));
  }, []);

  useEffect(() => {
    if (viewKey === undefined || settled) return;
    const timer = setTimeout(onSettled, SPLASH_SETTLE_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [viewKey, settled, onSettled]);

  useEffect(() => {
    if (viewKey === undefined || !settled || held) return;
    const timer = setTimeout(
      () => setView((v) => (v?.key === viewKey ? { ...v, held: true } : v)),
      SPLASH_MIN_HOLD_MS,
    );
    return () => clearTimeout(timer);
  }, [viewKey, settled, held]);

  const realView = view !== null && !view.replay;
  useEffect(() => {
    if (realView) markSplashIntroStarted();
  }, [realView]);

  // 只看 key 和淡出态：淡出途中落版或停够（不停留时会发生）换了 view 对象，也不重新计时。
  const isLeaving = view?.leaving ?? false;
  useEffect(() => {
    if (!isLeaving) return;
    const timer = setTimeout(
      () => setView((v) => (v && v.key === viewKey && v.leaving ? null : v)),
      SPLASH_LEAVE_MS,
    );
    return () => clearTimeout(timer);
  }, [isLeaving, viewKey]);

  // 整段在 DEV 分支里：正式包里 import.meta.env.DEV 是字面量 false，分支和 splashDevReplay 一起被去掉。
  useEffect(() => {
    if (import.meta.env.DEV) {
      return installSplashDevReplay({
        replay: (kind) =>
          setView(
            freshView(
              ++keyRef.current,
              kind === SPLASH_REPLAY_KIND.FIRST ? SPLASH_MODE.FULL : SPLASH_MODE.STATIC,
              true,
            ),
          ),
        dismiss: () => setView((v) => (v?.replay && !v.leaving ? { ...v, leaving: true } : v)),
      });
    }
    return undefined;
  }, []);

  const gate = useSplashLoginTheme(loginTheme && view !== null && !view.replay);
  if (!view) return null;
  const theme = gate.theme;
  if (gate.pending) {
    // 等登录页主题的那一小段：只铺底色。
    const style = theme?.background ? { backgroundColor: theme.background } : undefined;
    return (
      <div
        className="sd-splash z-[230] bg-app"
        data-startup-splash=""
        data-leaving={view.leaving ? "" : undefined}
        style={style}
      />
    );
  }
  if (theme?.media) {
    return (
      <ThemedSplash
        key={view.key}
        media={theme.media}
        background={theme.background}
        leaving={view.leaving}
        onSettled={onSettled}
        statusKey={statusKey}
      />
    );
  }
  // 只换了标志：完整动画里的线条和格子都是官方标志，改走静态形态。
  const mode = theme?.logoUrl && view.mode === SPLASH_MODE.FULL ? SPLASH_MODE.STATIC : view.mode;
  return (
    <StartupSplash
      key={view.key}
      mode={mode}
      leaving={view.leaving}
      onSettled={onSettled}
      statusKey={statusKey}
      logoUrl={theme?.logoUrl}
      background={theme?.background}
    />
  );
}
