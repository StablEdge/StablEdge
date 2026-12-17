/**
 * 主题自带的启动画面（`splash.media`）：一段视频或一张静态图，铺在主题底色上淡入；淡入完就算
 * 「落版」，之后的停留、淡出照官方画面的规矩由 `StartupSplashHost` 管。
 *
 * - 低图形 / 减少动态效果：视频不自动播，只停在首帧（方案 2.12）。
 * - 读不出来（报错）直接报落版，只剩底色，不卡住启动。
 */
import { useEffect, useRef, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { SPLASH_LEAVE_MS, SPLASH_REDUCED_FADE_MS } from "./splashConstants";
import { SPLASH_STATUS_KEY, type SplashStatusKey } from "./splashDemand";
import { prefersReducedMotion } from "./splashSession";

export interface ThemedSplashProps {
  media: { url: string; video: boolean };
  background: string | null;
  leaving?: boolean;
  onSettled?: () => void;
  statusKey?: SplashStatusKey;
}

const STATUS_NAMESPACES = ["shell", "auth"] as const;

export function ThemedSplash({
  media,
  background,
  leaving = false,
  onSettled,
  statusKey = SPLASH_STATUS_KEY.STARTUP,
}: ThemedSplashProps) {
  const { t, ready } = useTranslation(STATUS_NAMESPACES, { useSuspense: false });
  const isDark = useThemeStore(selectIsDark);
  const lowGraphics = useThemeStore((s) => s.lowGraphics);
  const still = lowGraphics || prefersReducedMotion();
  const settledRef = useRef(onSettled);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    settledRef.current = onSettled;
  });
  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const settleAfterFade = () => {
    if (timerRef.current !== null) return;
    timerRef.current = setTimeout(() => settledRef.current?.(), SPLASH_REDUCED_FADE_MS);
  };
  const settleNow = () => settledRef.current?.();

  const style = {
    "--sd-splash-leave-ms": `${SPLASH_LEAVE_MS}ms`,
    "--splash-fade-ms": `${SPLASH_REDUCED_FADE_MS}ms`,
    ...(background ? { backgroundColor: background } : null),
  } as CSSProperties;

  return (
    <div
      className="sd-splash z-[230] bg-app"
      data-startup-splash=""
      data-splash-themed=""
      data-tone={isDark ? "dark" : "light"}
      data-leaving={leaving ? "" : undefined}
      style={style}
    >
      <div role="status" aria-live="polite" className="sr-only">
        {ready === false ? null : t(statusKey)}
      </div>
      {media.video ? (
        <video
          className="sd-splash__media"
          src={media.url}
          autoPlay={!still}
          muted
          playsInline
          preload="auto"
          disablePictureInPicture
          aria-hidden
          onLoadedData={settleAfterFade}
          onError={settleNow}
        />
      ) : (
        <img
          className="sd-splash__media"
          src={media.url}
          alt=""
          aria-hidden
          onLoad={settleAfterFade}
          onError={settleNow}
        />
      )}
    </div>
  );
}
