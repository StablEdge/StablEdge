/**
 * 启动加载画面（第七版）：首次启动走完整动画，登录后的等待标志直接淡入再流光，
 * 减少动态效果时直接显示标志。画面上不显示任何文字，只保留一句给读屏软件的 role=status。
 * 分层从下到上：读屏句、第一幕视频、老标志线条与格线（canvas）、新标志的 31 个格子。
 */
import { useEffect, useRef, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { FOLD_REST_COLORS } from "../../shared/ui/foldSwallowConstants";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import {
  SPLASH_LEAVE_MS,
  SPLASH_SETTLE_MS,
  SPLASH_WAVE_OFFSET_MS,
  SPLASH_WAVE_PERIOD_MS,
  type SplashMode,
} from "./splashConstants";
import { SPLASH_CELLS } from "./splashCells";
import { SPLASH_STATUS_KEY, type SplashStatusKey } from "./splashDemand";
import { SplashPlayer } from "./splashPlayer";
import "./startupSplash.css";

/** 线条和格线用的主题前景色（与左侧栏文字同一个变量：深色白、浅色近黑）。 */
export const SPLASH_INK_VAR = "--sidebar-fg";

export type StartupSplashProps = {
  mode: SplashMode;
  /** 加载完成：整页淡出（时长 SPLASH_LEAVE_MS），由外层在淡完后卸载。 */
  leaving?: boolean;
  /** 标志落版（见 SplashPlayer 的 onSettled），外层从这一刻起算最短停留。 */
  onSettled?: () => void;
  /** 读屏句（带命名空间的 key）；默认启动文案。 */
  statusKey?: SplashStatusKey;
  /** 设备级登录页主题的 `brand.logo`：不画格子和线条，换成这张图淡入（外层同时改用静态形态）。 */
  logoUrl?: string | null;
  /** 设备级登录页主题的 `splash.background`（已按明暗取好）。 */
  background?: string | null;
};

const STATUS_NAMESPACES = ["shell", "auth"] as const;

type SplashVars = CSSProperties & Record<`--${string}`, string>;

function rootVars(isDark: boolean): SplashVars {
  const fold = FOLD_REST_COLORS[isDark ? "dark" : "light"];
  return {
    "--sd-splash-fold-left": fold.left,
    "--sd-splash-fold-crease": fold.crease,
    "--sd-splash-fold-right": fold.right,
    "--sd-splash-leave-ms": `${SPLASH_LEAVE_MS}ms`,
    "--sd-splash-settle-ms": `${SPLASH_SETTLE_MS}ms`,
    "--sd-splash-wave-ms": `${SPLASH_WAVE_PERIOD_MS}ms`,
    "--sd-splash-wave-offset-ms": `${SPLASH_WAVE_OFFSET_MS}ms`,
  };
}

export function StartupSplash({
  mode,
  leaving = false,
  onSettled,
  statusKey = SPLASH_STATUS_KEY.STARTUP,
  logoUrl = null,
  background = null,
}: StartupSplashProps) {
  // 挂在 i18n Provider 外面时（数据升级闸门的等待）语言包可能还没好，读屏句先空着，不念 key。
  const { t, ready } = useTranslation(STATUS_NAMESPACES, { useSuspense: false });
  const settledRef = useRef(onSettled);
  useEffect(() => {
    settledRef.current = onSettled;
  });
  const isDark = useThemeStore(selectIsDark);
  const rootRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const markRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const field = fieldRef.current;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const mark = markRef.current;
    if (!root || !field || !video || !canvas || !mark) return;
    const cells = Array.from(mark.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement,
    );
    const readInk = () => getComputedStyle(root).getPropertyValue(SPLASH_INK_VAR).trim();
    const player = new SplashPlayer(
      { root, field, video, canvas, mark, cells },
      mode,
      readInk,
      () => settledRef.current?.(),
    );
    player.start();
    const onResize = () => player.relayout();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      player.destroy();
    };
  }, [mode]);

  return (
    <div
      ref={rootRef}
      className="sd-splash z-[230] bg-app"
      data-startup-splash=""
      data-splash-mode={mode}
      data-tone={isDark ? "dark" : "light"}
      data-leaving={leaving ? "" : undefined}
      data-brand-logo={logoUrl ? "" : undefined}
      style={background ? { ...rootVars(isDark), backgroundColor: background } : rootVars(isDark)}
    >
      <div role="status" aria-live="polite" className="sr-only">
        {ready === false ? null : t(statusKey)}
      </div>
      <div ref={fieldRef} className="sd-splash__field" aria-hidden>
        <video ref={videoRef} muted playsInline preload="auto" disablePictureInPicture />
      </div>
      <canvas ref={canvasRef} className="sd-splash__lines" aria-hidden />
      <div ref={markRef} className="sd-splash__mark" aria-hidden>
        {SPLASH_CELLS.map((cell) => (
          <i
            key={`${cell.row}-${cell.col}`}
            className="sd-splash__cell"
            data-part={cell.part}
            style={{ "--d": `${cell.delayMs}ms` } as SplashVars}
          />
        ))}
      </div>
      {logoUrl ? <img className="sd-splash__logo" src={logoUrl} alt="" aria-hidden /> : null}
    </div>
  );
}
