/**
 * 缩略图条里的一块（产物卡方案 C2）：176 宽、120 高，整块就是预览面。
 *
 * 预览面：图片是缩略图（顶部对齐裁切）；md / 代码 / 纯文本是前 4 行；html 是地球图标加 `<title>`；
 * xlsx / docx / pdf 等是类型色底上的大图标。左上角是来源角标。
 * 标题和副信息常显，叠在底部的渐变上（与生图卡同一套渐变）。悬停或键盘聚焦时这层换成操作条：
 * 和产物栏行卡同一份按钮清单（`artifactQuickActions`）全部摆出来，最后是「⋯」（现有右键菜单）。
 * 点小块本身是主操作（查看 / 预览 / 打开）。
 */
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FileImage, Globe, Loader2, MoreHorizontal } from "../../shared/ui/icons";
import { ArtifactFileIcon } from "./ArtifactFileIcon";
import { ArtifactSourceBadge } from "./ArtifactSourceBadge";
import { ARTIFACT_KIND, ARTIFACT_PRIMARY_LABEL_KEY } from "./artifactKind";
import { artifactQuickActions } from "./artifactQuickActions";
import {
  ARTIFACT_GALLERY_ICON_SIZE,
  ARTIFACT_GLYPH_ICON_SIZE,
  ARTIFACT_TILE_CAPTION_CLASS,
  ARTIFACT_TILE_CLASS,
  ARTIFACT_TILE_GLYPH_CLASS,
  ARTIFACT_TILE_IMG_CLASS,
  ARTIFACT_TILE_IMG_HEIGHT,
  ARTIFACT_TILE_IMG_WIDTH,
  ARTIFACT_TILE_META_CLASS,
  ARTIFACT_TILE_OVERLAY_CLASS,
  ARTIFACT_TILE_OVERLAY_ICON_CLASS,
  ARTIFACT_TILE_OVERLAY_MORE_CLASS,
  ARTIFACT_TILE_OVERLAY_PRIMARY_CLASS,
  ARTIFACT_TILE_PREVIEW_CLASS,
  ARTIFACT_TILE_SNIPPET_CLASS,
  ARTIFACT_TILE_TITLE_CLASS,
} from "./galleryConstants";
import type { ArtifactItem } from "./types";
import { useArtifactLabels } from "./useArtifactCard";
import { useArtifactPreviewModel, type ArtifactPreviewModel } from "./useArtifactPreviewModel";
import { ARTIFACT_THUMB_STATUS } from "./useArtifactThumb";

/** 缩略图条用它找可聚焦的小块（键盘左右移动焦点）；须与下面小块根元素上的属性名一致。 */
export const ARTIFACT_TILE_ATTR = "data-artifact-tile";

const TEXT_SNIPPET_KINDS: ReadonlySet<string> = new Set([
  ARTIFACT_KIND.MARKDOWN,
  ARTIFACT_KIND.CODE,
  ARTIFACT_KIND.TEXT,
]);

function Glyph({ tint, children }: { tint: string; children: ReactNode }) {
  return <div className={`${ARTIFACT_TILE_GLYPH_CLASS} ${tint}`}>{children}</div>;
}

function TilePreview({ item, model }: { item: ArtifactItem; model: ArtifactPreviewModel }) {
  const { t } = useTranslation("artifacts");
  const { kindSpec, thumb, text, missing } = model;
  const typeLabel = kindSpec.ext.toUpperCase();
  const fileIcon = <ArtifactFileIcon fileName={item.fileName} size={ARTIFACT_GLYPH_ICON_SIZE} />;

  if (missing) {
    return (
      <Glyph tint={kindSpec.tintClass}>
        {fileIcon}
        <span>{t("card.missing")}</span>
      </Glyph>
    );
  }
  if (kindSpec.kind === ARTIFACT_KIND.IMAGE) {
    const { state, markBroken } = thumb;
    if (state.status === ARTIFACT_THUMB_STATUS.READY) {
      return (
        <img
          src={state.src}
          alt={item.fileName}
          width={ARTIFACT_TILE_IMG_WIDTH}
          height={ARTIFACT_TILE_IMG_HEIGHT}
          decoding="async"
          draggable={false}
          onError={markBroken}
          className={ARTIFACT_TILE_IMG_CLASS}
        />
      );
    }
    if (state.status === ARTIFACT_THUMB_STATUS.PENDING) {
      return (
        <Glyph tint={kindSpec.tintClass}>
          <Loader2 size={ARTIFACT_GALLERY_ICON_SIZE} className="animate-spin text-fg-subtle" />
        </Glyph>
      );
    }
    const tooLarge = state.status === ARTIFACT_THUMB_STATUS.TOO_LARGE;
    return (
      <Glyph tint={kindSpec.tintClass}>
        <FileImage size={ARTIFACT_GLYPH_ICON_SIZE} className="text-info" />
        <span>{tooLarge ? t("card.imageTooLarge") : typeLabel}</span>
      </Glyph>
    );
  }
  if (TEXT_SNIPPET_KINDS.has(kindSpec.kind) && text && text.head.length > 0) {
    const boldFirst = kindSpec.kind === ARTIFACT_KIND.MARKDOWN;
    return (
      <div className={ARTIFACT_TILE_SNIPPET_CLASS} aria-hidden="true">
        {text.head.map((line, index) => (
          <div
            key={index}
            className={index === 0 && boldFirst ? "truncate font-semibold text-fg" : "truncate"}
          >
            {line || " "}
          </div>
        ))}
      </div>
    );
  }
  if (kindSpec.kind === ARTIFACT_KIND.HTML) {
    return (
      <Glyph tint={kindSpec.tintClass}>
        <Globe size={ARTIFACT_GLYPH_ICON_SIZE} className="text-info" />
        <span className="max-w-full truncate">{text?.title || item.fileName}</span>
      </Glyph>
    );
  }
  return (
    <Glyph tint={kindSpec.tintClass}>
      {fileIcon}
      {typeLabel ? <span>{typeLabel}</span> : null}
    </Glyph>
  );
}

function stopAnd(run: () => void) {
  return (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    run();
  };
}

export function ArtifactTile({ item }: { item: ArtifactItem }) {
  const { t } = useTranslation("artifacts");
  const model = useArtifactPreviewModel(item, { withType: false, withTitle: false });
  const { kindSpec, thumb, missing, actions, menu, displayTitle } = model;
  const labels = useArtifactLabels();
  const primaryLabel = t(ARTIFACT_PRIMARY_LABEL_KEY[kindSpec.primary]);
  const busy = actions.busy;
  // 文件已不在原位置时只留「⋯」（里面是复制路径和删除记录）。
  const quickActions = missing
    ? []
    : artifactQuickActions(
        item.fileName,
        {
          open: actions.open,
          reveal: actions.reveal,
          saveAs: () => void actions.saveAs(),
          install: actions.install,
          saveToProject: actions.saveToProject,
        },
        labels,
      );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    model.runPrimary();
  };

  return (
    <>
      <div
        ref={thumb.ref}
        role="button"
        tabIndex={0}
        data-artifact-tile=""
        data-testid="artifact-tile"
        data-thumb-status={thumb.state.status}
        aria-label={`${primaryLabel}: ${displayTitle}`}
        aria-disabled={missing || busy || undefined}
        title={missing ? t("card.missing") : displayTitle}
        className={ARTIFACT_TILE_CLASS}
        onClick={model.runPrimary}
        onKeyDown={onKeyDown}
        onContextMenu={menu.openMenu}
      >
        <div className={ARTIFACT_TILE_PREVIEW_CLASS}>
          <TilePreview item={item} model={model} />
          <ArtifactSourceBadge source={item.source} />
          <div className={ARTIFACT_TILE_CAPTION_CLASS}>
            <p className={ARTIFACT_TILE_TITLE_CLASS}>{displayTitle}</p>
            <p className={ARTIFACT_TILE_META_CLASS}>{model.meta}</p>
          </div>
          <div className={ARTIFACT_TILE_OVERLAY_CLASS}>
            {quickActions.map(({ id, label, icon: Icon, primary, run }) => (
              <button
                key={id}
                type="button"
                className={
                  primary ? ARTIFACT_TILE_OVERLAY_PRIMARY_CLASS : ARTIFACT_TILE_OVERLAY_ICON_CLASS
                }
                disabled={busy}
                onClick={stopAnd(run)}
                aria-label={label}
                title={label}
              >
                <Icon size={ARTIFACT_GALLERY_ICON_SIZE} aria-hidden="true" />
              </button>
            ))}
            <button
              type="button"
              className={ARTIFACT_TILE_OVERLAY_MORE_CLASS}
              onClick={menu.openMenu}
              aria-label={t("card.more")}
              title={t("card.more")}
              aria-haspopup="menu"
              aria-expanded={menu.menuOpen}
            >
              <MoreHorizontal size={ARTIFACT_GALLERY_ICON_SIZE} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
      {menu.overlays}
    </>
  );
}
