/**
 * 登录页背景：设备级登录页主题给了 `login.background` 就铺主题的图片或视频，再盖一层不低于
 * 0.3 的遮罩（保证登录框看得清）；没给就是官方的 `LoginBackground`。顺带在登录页挂着期间
 * 套 `login.tokens`。
 *
 * - 两种视频都给时照官方顺序挑能播的（mp4 优先，再 webm）。
 * - 低图形 / 减少动态效果（`useLoginBackgroundStill`）：有图片用图片，否则视频只停在首帧。
 * - 视频报错退回图片，再没有就是登录底色。
 */
import { useMemo, useState } from "react";
import { TEAM_LOGIN_PARTS } from "../../../flavor/teamLoginParts";
import type { LoginBackground as LoginBackgroundSpec } from "../../../generated/commands";
import type { ThemeAssetPool } from "../runtime/themeAssetUrls";
import { clampLoginVeil, pickLoginVideo } from "./loginBackgroundPick";
import { readLoginThemeCache } from "./loginThemeCache";
import { useLoginAssetUrl, useLoginTheme, useLoginTokenStyle } from "./loginThemeRuntime";

function ThemedMedia({
  background,
  pool,
}: {
  background: LoginBackgroundSpec;
  pool: ThemeAssetPool;
}) {
  const still = TEAM_LOGIN_PARTS.useLoginBackgroundStill();
  const [videoFailed, setVideoFailed] = useState(false);
  const videoHash = useMemo(
    () =>
      videoFailed || (still && background.image) ? null : pickLoginVideo(background.video, pool),
    [background, pool, still, videoFailed],
  );
  const imageUrl = useLoginAssetUrl(pool, background.image);
  const videoUrl = useLoginAssetUrl(pool, videoHash);
  return (
    <div
      className="absolute inset-0 overflow-hidden bg-login-backdrop"
      data-login-theme-background=""
    >
      {imageUrl && !videoUrl ? (
        <img
          src={imageUrl}
          alt=""
          aria-hidden
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : null}
      {videoUrl ? (
        <video
          key={videoUrl}
          src={videoUrl}
          className="absolute inset-0 block h-full w-full object-cover"
          autoPlay={!still}
          loop
          muted
          playsInline
          preload="auto"
          disablePictureInPicture
          onError={() => setVideoFailed(true)}
        />
      ) : null}
      <div
        className="absolute inset-0 bg-login-backdrop"
        style={{ opacity: clampLoginVeil(background.veil) }}
        aria-hidden
      />
    </div>
  );
}

export function ThemedLoginBackground() {
  const snapshot = useLoginTheme();
  const ready = snapshot.status === "ready";
  // 首帧：get 还没回来时先套缓存里的 token，回来后按真值。
  const [cached] = useState(readLoginThemeCache);
  const login = snapshot.payload?.manifest.login;
  useLoginTokenStyle(ready ? login?.tokens : cached?.tokens);
  if (ready && snapshot.pool && login?.background) {
    return <ThemedMedia background={login.background} pool={snapshot.pool} />;
  }
  // 缓存说有主题：等 get 回来前只铺底色，免得先闪一下官方动画。
  if (!ready && cached) return <div className="absolute inset-0 bg-login-backdrop" aria-hidden />;
  return <TEAM_LOGIN_PARTS.LoginBackground />;
}
