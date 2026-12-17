import { DEFAULT_FILE_ICON } from "./fileIcons.generated";
import { FILE_ICON_DEFAULT_SIZE } from "./constants";
import { getSizedFileIconSvg, resolveFileIconName } from "./fileIconResolver";

interface FileIconProps {
  /** 文件名（含扩展名）；按扩展名解析图标。与 iconName 二选一。 */
  fileName?: string;
  /** 直接指定图标基名（如 folder / folder-open）；优先于 fileName。 */
  iconName?: string;
  /** 像素尺寸。 */
  size?: number;
  className?: string;
}

/**
 * 文件类型图标（Material Icon Theme，彩色）。统一供文件树 / 输入框附件 /
 * 新建文件等处使用，保证「扩展名 → 图标」映射单一来源、视觉对齐一致。
 */
export function FileIcon({
  fileName,
  iconName,
  size = FILE_ICON_DEFAULT_SIZE,
  className,
}: FileIconProps) {
  const name = iconName ?? (fileName ? resolveFileIconName(fileName) : DEFAULT_FILE_ICON);
  const html = getSizedFileIconSvg(name, size);
  if (!html) return null;
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center${className ? ` ${className}` : ""}`}
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
