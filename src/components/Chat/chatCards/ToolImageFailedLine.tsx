/**
 * 图片加载失败时的一行提示（代替原来占一大块的失败占位）。
 *
 * - 一张失败：图标 +「图片无法加载」+ 文件名（过长截断）。文件名能点开查看器、右键走媒体菜单，
 *   文件其实还在、只是缩略图解不出来时仍有路可走（0045）。
 * - 多张失败：图标 +「N 张图片无法加载」，悬停列出全部路径。
 * - 失败的都是本机文件且在同一个文件夹时，后面跟「在文件夹中显示」；否则只显示文字。
 */
import type { MouseEvent } from "react";
import { ImageOff } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { threadIdOfNode } from "../../../features/chat/composerInsert";
import { mediaDataAttrs } from "../../../features/media/menu/mediaTarget";
import { TOOL_ICON_SIZE_SMALL } from "../constants";
import { openImageLightbox } from "../imageLightboxStore";
import { imageFileName, revealTargetOf } from "./toolImages";

const LINE_CLASS = "flex min-w-0 max-w-full items-center gap-1.5 text-caption text-fg-subtle";
const NAME_CLASS = "min-w-0 truncate text-left text-fg-secondary hover:text-fg hover:underline";
const ACTION_CLASS = "shrink-0 text-info hover:underline";

export function ToolImageFailedLine({ paths }: { paths: string[] }) {
  const { t } = useTranslation("chat");
  if (paths.length === 0) return null;
  const single = paths.length === 1;
  const name = imageFileName(paths[0]);
  const revealTarget = revealTargetOf(paths);

  const open = (event: MouseEvent<HTMLButtonElement>) =>
    openImageLightbox({ path: paths[0], name, threadId: threadIdOfNode(event.currentTarget) });
  // 文件已经不在时资源管理器打不开，这一行也没有更多可做的，忽略即可。
  const reveal = (path: string) =>
    void invokeCmd(CMD.FS_REVEAL_IN_EXPLORER, { path }).catch(() => undefined);

  return (
    <div
      data-testid="tool-image-failed"
      data-failed-count={paths.length}
      title={paths.join("\n")}
      className={LINE_CLASS}
    >
      <ImageOff size={TOOL_ICON_SIZE_SMALL} className="shrink-0" />
      <span className="shrink-0">
        {single ? t("tool.imageLoadFailed") : t("tool.imagesLoadFailed", { count: paths.length })}
      </span>
      {single && (
        <button
          type="button"
          {...mediaDataAttrs({ kind: "image", name, path: paths[0] })}
          data-testid="tool-image-failed-name"
          onClick={open}
          className={NAME_CLASS}
        >
          {name}
        </button>
      )}
      {revealTarget && (
        <button type="button" onClick={() => reveal(revealTarget)} className={ACTION_CLASS}>
          {t("tool.revealInFolder")}
        </button>
      )}
    </div>
  );
}
