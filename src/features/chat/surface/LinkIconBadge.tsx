import { useEffect, useState, type ReactNode } from "react";
import { Globe } from "../../../shared/ui/icons";
import { FileIcon } from "../../../components/fileIcons/FileIcon";
import { FOLDER_ICON } from "../../../components/fileIcons/fileIcons.generated";
import { cachedSiteFavicon, loadSiteFavicon } from "../../../components/Chat/siteFavicon";

/** 徽标里文件图标的像素尺寸（FileIcon 按 px 生成 SVG）。 */
const LINK_BADGE_FILE_ICON_SIZE = 11;
/** 站点图标取不到时的地球图标尺寸。 */
const LINK_BADGE_GLOBE_ICON_SIZE = 10;
/** 站点 favicon（svg / png / ico / webp 都按 img 渲染）在徽标里的尺寸。 */
const LINK_BADGE_FAVICON_CLASS = "h-2.5 w-2.5 rounded-sm object-contain";

const LINK_BADGE_CLASS =
  "inline-flex h-4 w-4 shrink-0 items-center justify-center self-center overflow-hidden rounded-full bg-chat-link-badge ring-1 ring-chat-divider";

/**
 * 对话里可打开地址（本机文件 / 文件夹、网址）前的小圆徽标：白底圆球里放文件类型图标或站点图标。
 * 底色读 `--chat-link-badge-bg`，深浅色都用白底，彩色文件图标和深色 favicon 都看得清。
 */
export function LinkIconBadge({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden data-testid="link-icon-badge" className={LINK_BADGE_CLASS}>
      {children}
    </span>
  );
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** 本机文件 / 文件夹：与编辑器文件树同一套文件类型图标。 */
export function FileLinkBadge({
  path,
  isDirectory = false,
}: {
  path: string;
  isDirectory?: boolean;
}) {
  return (
    <LinkIconBadge>
      {isDirectory ? (
        <FileIcon iconName={FOLDER_ICON} size={LINK_BADGE_FILE_ICON_SIZE} />
      ) : (
        <FileIcon fileName={baseName(path)} size={LINK_BADGE_FILE_ICON_SIZE} />
      )}
    </LinkIconBadge>
  );
}

/**
 * 网址：站点自己的 favicon（同浏览器标签页），取不到或加载失败时用地球。
 * `deferFetch`：只用已缓存的图标、不发抓取（流式在写块里的半截主机名，见 `LiveMarkdownBlockContext`）。
 */
export function SiteLinkBadge({
  origin,
  deferFetch = false,
}: {
  origin: string;
  deferFetch?: boolean;
}) {
  const [icon, setIcon] = useState(() => cachedSiteFavicon(origin) ?? null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    let active = true;
    setBroken(false);
    if (deferFetch) {
      setIcon(cachedSiteFavicon(origin) ?? null);
      return () => undefined;
    }
    void loadSiteFavicon(origin).then((next) => {
      if (active) setIcon(next);
    });
    return () => {
      active = false;
    };
  }, [origin, deferFetch]);
  return (
    <LinkIconBadge>
      {!icon || broken ? (
        <Globe size={LINK_BADGE_GLOBE_ICON_SIZE} className="text-fg-muted" aria-hidden />
      ) : (
        <img
          src={icon}
          alt=""
          aria-hidden
          draggable={false}
          onError={() => setBroken(true)}
          className={LINK_BADGE_FAVICON_CLASS}
        />
      )}
    </LinkIconBadge>
  );
}
