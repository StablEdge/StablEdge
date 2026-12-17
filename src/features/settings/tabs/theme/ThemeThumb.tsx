/**
 * 主题库列表里的小图：优先主题图标（导入时已重编码为 png），没有就用预览图。
 * 列表摘要里只有资源哈希、没有大小，这里读一块（≤ 8 MB，图标与预览图远小于此）就够；
 * 位图格式由浏览器按内容识别。地址随组件卸载撤销。
 */
import { useEffect, useState } from "react";
import type { ThemeSummary } from "../../../../generated/commands";
import { themeApi } from "../../../theme/api/themeApi";
import { THEME_ASSET_CHUNK_BYTES, toArrayBuffer } from "../../../theme/runtime/assetBytes";

const THUMB_CLASS = "h-10 w-14 shrink-0 rounded-chat-control bg-chat-inset object-cover";

export function ThemeThumb({ theme }: { theme: ThemeSummary }) {
  const hash = theme.iconHash ?? theme.previewHash;
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!hash) return undefined;
    let alive = true;
    let issued: string | null = null;
    themeApi
      .readAsset(theme.themeId, hash, 0, THEME_ASSET_CHUNK_BYTES)
      .then((chunk) => {
        if (!alive) return;
        issued = URL.createObjectURL(new Blob([toArrayBuffer(chunk)]));
        setUrl(issued);
      })
      .catch(() => {
        if (alive) setUrl(null);
      });
    return () => {
      alive = false;
      if (issued) URL.revokeObjectURL(issued);
    };
  }, [hash, theme.themeId]);

  if (!hash || !url) return <span aria-hidden="true" className={THUMB_CLASS} />;
  return <img src={url} alt="" className={THUMB_CLASS} />;
}
