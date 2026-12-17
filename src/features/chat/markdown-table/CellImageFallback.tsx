/**
 * 表格单元格里的图片加载失败或地址不允许（外网 http(s)、未知协议）时的紧凑占位：
 * 虚线框 + 图标 + 替代文字（没有替代文字时用文件名），外网图片另起一行说明未加载。
 * 宽度与单元格缩略图同为 max-w-40，不会把表格撑宽。
 */
import { ImageOff } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { baseName } from "../../media/viewer/mediaSource";
import {
  MARKDOWN_IMAGE_ALT_ATTR,
  MARKDOWN_IMAGE_SOURCE_ATTR,
  TABLE_CELL_ICON_SIZE,
} from "./constants";

const REMOTE_IMAGE_URL = /^https?:\/\//i;

export function isRemoteImageSource(source: string): boolean {
  return REMOTE_IMAGE_URL.test(source.trim());
}

export function CellImageFallback({ source, alt }: { source: string; alt: string }) {
  const { t } = useTranslation("chat");
  const label = alt || baseName(source) || source;
  return (
    <span
      role="img"
      aria-label={label}
      {...{ [MARKDOWN_IMAGE_SOURCE_ATTR]: source, [MARKDOWN_IMAGE_ALT_ATTR]: alt }}
      className="inline-flex max-w-40 items-start gap-1.5 rounded-md border border-dashed border-line px-2 py-1.5 text-caption text-fg-muted"
    >
      <ImageOff size={TABLE_CELL_ICON_SIZE} aria-hidden className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">
        {label}
        {isRemoteImageSource(source) ? (
          <span className="block text-fg-subtle">{t("markdownTable.remoteImageBlocked")}</span>
        ) : null}
      </span>
    </span>
  );
}
