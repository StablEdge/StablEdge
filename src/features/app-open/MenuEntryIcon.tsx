import { useEffect, useState } from "react";
import type { LucideIcon } from "../../shared/ui/icons";

const SVG_FILL_CLASS = "[&>svg]:h-full [&>svg]:w-full";

/**
 * 菜单项前导图标，三档回退：
 * 1. `iconHtml`：内置品牌图标（单色 currentColor，随主题可读）；
 * 2. `iconSrc`：宿主从应用 / 文件提取的 PNG；
 * 3. `icon`：lucide 线框图标。
 *
 * 图片加载失败（某台机器取不到图标）时继续往下一档退，菜单里不会出现空白格。
 */
export function MenuEntryIcon({
  icon: Icon,
  iconHtml,
  iconSrc,
  size,
  className = "shrink-0",
}: {
  icon: LucideIcon;
  /** 内联 SVG 字符串（内置品牌图标）。 */
  iconHtml?: string | null;
  /** 真实应用图标地址；空值时用 `icon`。 */
  iconSrc?: string | null;
  size: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  // 换了一个应用图标（同一菜单项复用于不同路径 / 浏览器）时重新给图片一次机会。
  useEffect(() => {
    setFailed(false);
  }, [iconSrc]);

  if (iconHtml) {
    return (
      <span
        aria-hidden
        className={`${className} inline-flex items-center justify-center ${SVG_FILL_CLASS}`}
        style={{ width: size, height: size }}
        dangerouslySetInnerHTML={{ __html: iconHtml }}
      />
    );
  }
  if (iconSrc && !failed) {
    return (
      <img
        src={iconSrc}
        alt=""
        aria-hidden
        draggable={false}
        onError={() => setFailed(true)}
        className={`${className} select-none object-contain`}
        style={{ width: size, height: size }}
      />
    );
  }
  return <Icon size={size} className={className} />;
}
