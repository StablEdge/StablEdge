/**
 * 单张大图卡（产物卡方案 C）：本轮只有一张图片产物时，卡片本身就是预览。
 *
 * 图按原比例显示（最宽 512，最高 min(30rem, 50vh)，与工具图片网格单张同一规则），左上角半透明
 * 来源角标，标题和副信息叠在图底部的渐变上（C2）；图下面一排带字按钮：查看大图（主）、用系统应用打开、在文件夹中显示、另存为，
 * 外加「⋯」（就是现有右键菜单）。登记处的就地出图照旧显示，这张卡不取代它（11-18 定的不去重）。
 */
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Download,
  ExternalLink,
  FileImage,
  FolderSearch,
  Loader2,
  MoreHorizontal,
  ZoomIn,
  type LucideIcon,
} from "../../shared/ui/icons";
import { ArtifactFileIcon } from "./ArtifactFileIcon";
import { ArtifactSourceBadge } from "./ArtifactSourceBadge";
import {
  ARTIFACT_GALLERY_ICON_SIZE,
  ARTIFACT_GLYPH_ICON_SIZE,
  ARTIFACT_ICON_BUTTON_CLASS,
  ARTIFACT_PREVIEW_BAR_CLASS,
  ARTIFACT_PREVIEW_CAPTION_CLASS,
  ARTIFACT_PREVIEW_CARD_CLASS,
  ARTIFACT_PREVIEW_FRAME_CLASS,
  ARTIFACT_PREVIEW_IMG_CLASS,
  ARTIFACT_PREVIEW_META_CLASS,
  ARTIFACT_PREVIEW_PLACEHOLDER_CLASS,
  ARTIFACT_PREVIEW_TITLE_CLASS,
  ARTIFACT_TEXT_BUTTON_CLASS,
  ARTIFACT_TEXT_BUTTON_PRIMARY_CLASS,
} from "./galleryConstants";
import type { ArtifactItem } from "./types";
import { useArtifactPreviewModel, type ArtifactPreviewModel } from "./useArtifactPreviewModel";
import { ARTIFACT_THUMB_STATUS } from "./useArtifactThumb";

function TextButton({
  icon: Icon,
  label,
  primary = false,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  primary?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={primary ? ARTIFACT_TEXT_BUTTON_PRIMARY_CLASS : ARTIFACT_TEXT_BUTTON_CLASS}
    >
      <Icon size={ARTIFACT_GALLERY_ICON_SIZE} aria-hidden="true" />
      {label}
    </button>
  );
}

function Placeholder({ children }: { children: ReactNode }) {
  return <span className={ARTIFACT_PREVIEW_PLACEHOLDER_CLASS}>{children}</span>;
}

function PreviewBody({ item, model }: { item: ArtifactItem; model: ArtifactPreviewModel }) {
  const { t } = useTranslation("artifacts");
  const { state, markBroken } = model.thumb;
  switch (state.status) {
    case ARTIFACT_THUMB_STATUS.READY:
      return (
        <img
          src={state.src}
          alt={item.fileName}
          decoding="async"
          draggable={false}
          onError={markBroken}
          className={ARTIFACT_PREVIEW_IMG_CLASS}
        />
      );
    case ARTIFACT_THUMB_STATUS.PENDING:
      return (
        <Placeholder>
          <Loader2 size={ARTIFACT_GALLERY_ICON_SIZE} className="animate-spin text-fg-subtle" />
        </Placeholder>
      );
    case ARTIFACT_THUMB_STATUS.TOO_LARGE:
      return (
        <Placeholder>
          <FileImage size={ARTIFACT_GLYPH_ICON_SIZE} className="text-info" />
          <span>{t("card.imageTooLarge")}</span>
        </Placeholder>
      );
    case ARTIFACT_THUMB_STATUS.MISSING:
      return (
        <Placeholder>
          <ArtifactFileIcon fileName={item.fileName} size={ARTIFACT_GLYPH_ICON_SIZE} />
          <span>{t("card.missing")}</span>
        </Placeholder>
      );
    default:
      return (
        <Placeholder>
          <ArtifactFileIcon fileName={item.fileName} size={ARTIFACT_GLYPH_ICON_SIZE} />
        </Placeholder>
      );
  }
}

export function ArtifactPreviewCard({ item }: { item: ArtifactItem }) {
  const { t } = useTranslation("artifacts");
  const model = useArtifactPreviewModel(item, { withType: true, withTitle: true });
  const { thumb, missing, actions, menu } = model;
  const disabled = missing || actions.busy;
  const meta = [item.fileName, model.meta].filter(Boolean).join(" · ");
  const viewLarge = t("card.viewLarge");
  const openMore = (event: MouseEvent<HTMLButtonElement>) => menu.openMenu(event);

  return (
    <>
      <div
        ref={thumb.ref}
        data-testid="artifact-preview-card"
        data-thumb-status={thumb.state.status}
        className={ARTIFACT_PREVIEW_CARD_CLASS}
        onContextMenu={menu.openMenu}
      >
        <button
          type="button"
          className={ARTIFACT_PREVIEW_FRAME_CLASS}
          onClick={model.runPrimary}
          disabled={missing}
          aria-label={`${viewLarge}: ${model.displayTitle}`}
          title={viewLarge}
        >
          <PreviewBody item={item} model={model} />
          <ArtifactSourceBadge source={item.source} />
          {/* 按钮里只能放短语内容，标题层用 span。 */}
          <span className={ARTIFACT_PREVIEW_CAPTION_CLASS}>
            <span className={ARTIFACT_PREVIEW_TITLE_CLASS}>{model.displayTitle}</span>
            <span className={ARTIFACT_PREVIEW_META_CLASS}>{meta}</span>
          </span>
        </button>
        <div className={ARTIFACT_PREVIEW_BAR_CLASS}>
          <TextButton
            primary
            icon={ZoomIn}
            label={viewLarge}
            disabled={disabled}
            onClick={model.runPrimary}
          />
          <TextButton
            icon={ExternalLink}
            label={t("card.openWithSystem")}
            disabled={disabled}
            onClick={actions.open}
          />
          <TextButton
            icon={FolderSearch}
            label={t("action.revealFolder")}
            disabled={disabled}
            onClick={actions.reveal}
          />
          <TextButton
            icon={Download}
            label={t("action.saveAs")}
            disabled={disabled}
            onClick={() => void actions.saveAs()}
          />
          <button
            type="button"
            className={ARTIFACT_ICON_BUTTON_CLASS}
            onClick={openMore}
            aria-label={t("card.more")}
            title={t("card.more")}
            aria-haspopup="menu"
            aria-expanded={menu.menuOpen}
          >
            <MoreHorizontal size={ARTIFACT_GALLERY_ICON_SIZE} aria-hidden="true" />
          </button>
        </div>
      </div>
      {menu.overlays}
    </>
  );
}
