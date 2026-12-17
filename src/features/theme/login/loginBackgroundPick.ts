/**
 * 登录页主题背景的纯计算：遮罩下限、按官方顺序挑能播的视频（方案 2.12）。
 */
import type { ThemeAssetPool } from "../runtime/themeAssetUrls";

/** 遮罩不透明度下限（方案 2.12：保证登录框看得清）。 */
export const LOGIN_VEIL_FLOOR = 0.3;
/** 官方登录背景的顺序：mp4（H.264）优先，再 webm（VP9）。 */
const VIDEO_MIME_ORDER = ["video/mp4", "video/webm"];

export function clampLoginVeil(veil: number | null | undefined): number {
  const value = typeof veil === "number" && Number.isFinite(veil) ? veil : LOGIN_VEIL_FLOOR;
  return Math.min(1, Math.max(LOGIN_VEIL_FLOOR, value));
}

function canPlay(mime: string): boolean {
  try {
    return document.createElement("video").canPlayType(mime) !== "";
  } catch {
    return false;
  }
}

/** 按官方顺序挑第一条能播的视频；都播不了返回 null。 */
export function pickLoginVideo(
  hashes: readonly string[],
  pool: Pick<ThemeAssetPool, "info">,
  playable: (mime: string) => boolean = canPlay,
): string | null {
  const rank = (mime: string) => {
    const index = VIDEO_MIME_ORDER.findIndex((prefix) => mime.startsWith(prefix));
    return index < 0 ? VIDEO_MIME_ORDER.length : index;
  };
  const candidates = hashes
    .map((hash) => pool.info(hash))
    .filter((info): info is NonNullable<typeof info> => info !== null && playable(info.mime))
    .sort((a, b) => rank(a.mime) - rank(b.mime));
  return candidates[0]?.hash ?? null;
}
