/**
 * 启动画面跟设备级登录页主题（方案 2.12 / 4.1）：最多等 `ui_login_theme_get` 300 ms，没拿到就放
 * 官方动画；等的期间只铺缓存里的底色。主题给了 `splash.media`（视频或图片）时再多等一会儿读
 * 资源，读不到也退回官方动画（只换标志）。
 *
 * 每次启用（启动画面出现）只判一次：判完以后主题再变也不在动画中途换。
 *
 * 没有首帧缓存（这台电脑没用过登录页主题，绝大多数情况）就不等，直接官方动画；仍照常读一次，
 * 读到主题会写下缓存，下次启动就等。代价是刚设置（或「跟当前主题」刚刷新）后的第一次启动还是官方动画。
 */
import { useEffect, useRef, useState } from "react";
import type { LoginThemePayload } from "../../../generated/commands";
import { selectIsDark, useThemeStore } from "../../../stores/themeStore";
import { readLoginThemeCache, safeCssColor, type SplashBackgroundPair } from "./loginThemeCache";
import { getLoginThemeSnapshot, useLoginTheme, type LoginThemeSnapshot } from "./loginThemeRuntime";

export const SPLASH_THEME_WAIT_MS = 300;
export const SPLASH_MEDIA_WAIT_MS = 1500;

export interface SplashThemeMedia {
  url: string;
  video: boolean;
}

export interface SplashLoginTheme {
  /** 按当前明暗取好的底色。 */
  background: string | null;
  logoUrl: string | null;
  media: SplashThemeMedia | null;
}

export interface SplashLoginGate {
  /** 还在等：只铺 `theme.background`。 */
  pending: boolean;
  /** `null` = 官方。 */
  theme: SplashLoginTheme | null;
}

interface Decided {
  background: SplashBackgroundPair;
  logoUrl: string | null;
  media: SplashThemeMedia | null;
}

function backgroundOf(payload: LoginThemePayload): SplashBackgroundPair {
  const bg = payload.manifest.splash?.background;
  return { light: safeCssColor(bg?.light), dark: safeCssColor(bg?.dark) };
}

function decide(snapshot: LoginThemeSnapshot, media: SplashThemeMedia | null): Decided | null {
  if (snapshot.status !== "ready" || !snapshot.payload) return null;
  return { background: backgroundOf(snapshot.payload), logoUrl: snapshot.logoUrl, media };
}

export function useSplashLoginTheme(enabled: boolean): SplashLoginGate {
  const isDark = useThemeStore(selectIsDark);
  const snapshot = useLoginTheme(enabled);
  const [cached, setCached] = useState(readLoginThemeCache);
  // undefined = 还在等；null = 官方。
  const [decided, setDecided] = useState<Decided | null | undefined>(() =>
    cached ? undefined : null,
  );
  const deadline = useRef(0);

  useEffect(() => {
    if (!enabled) {
      const next = readLoginThemeCache();
      setCached(next);
      setDecided(next ? undefined : null);
      return;
    }
    deadline.current = Date.now() + SPLASH_THEME_WAIT_MS;
  }, [enabled]);

  useEffect(() => {
    if (!enabled || decided !== undefined) return;
    let done = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const finish = (value: Decided | null) => {
      if (done) return;
      done = true;
      setDecided(value);
    };
    const mediaHash = snapshot.payload?.manifest.splash?.media;
    if (snapshot.status !== "ready") {
      const left = Math.max(0, deadline.current - Date.now());
      timers.push(setTimeout(() => finish(decide(getLoginThemeSnapshot(), null)), left));
    } else if (!mediaHash || !snapshot.pool) {
      finish(decide(snapshot, null));
    } else {
      const pool = snapshot.pool;
      timers.push(setTimeout(() => finish(decide(snapshot, null)), SPLASH_MEDIA_WAIT_MS));
      void pool.url(mediaHash).then((url) => {
        const video = pool.info(mediaHash)?.mime.startsWith("video/") ?? false;
        finish(decide(snapshot, url ? { url, video } : null));
      });
    }
    return () => {
      done = true;
      timers.forEach(clearTimeout);
    };
  }, [enabled, decided, snapshot]);

  if (!enabled) return { pending: false, theme: null };
  const tone = isDark ? "dark" : "light";
  if (decided === undefined) {
    const background = cached?.splashBackground[tone] ?? null;
    return {
      pending: true,
      theme: { background: safeCssColor(background), logoUrl: null, media: null },
    };
  }
  if (decided === null) return { pending: false, theme: null };
  return {
    pending: false,
    theme: { background: decided.background[tone], logoUrl: decided.logoUrl, media: decided.media },
  };
}
