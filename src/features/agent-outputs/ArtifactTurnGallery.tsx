/**
 * 对话里一轮的产物（产物卡方案 C，11-30 用户选定）。
 *
 * - 只有一个产物且是图片：单张大图卡 `ArtifactPreviewCard`。
 * - 其余：顶部一行「本轮产物 共 N 个 · 在产物栏查看 ›」，下面是横向缩略图条 `ArtifactStrip`。
 *   「在产物栏查看」打开现有产物栏（本对话视图），设置里关掉「在右侧产物栏显示」时不出这个入口。
 *
 * 不和登记处的就地出图去重（11-18 定，11-30 维持）：这里只管轮末，`dedupeArtifactImages` /
 * `ArtifactImageBlock` 不受影响。
 */
import { useTranslation } from "react-i18next";
import { ChevronRight, Layers } from "../../shared/ui/icons";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR, useArtifactDisplayPref } from "./artifactDisplayPrefs";
import { ARTIFACT_KIND, artifactKindOf } from "./artifactKind";
import { useScopedArtifactPanelOwner } from "./artifactPanelOwner";
import { ArtifactPreviewCard } from "./ArtifactPreviewCard";
import { ArtifactStrip } from "./ArtifactStrip";
import {
  ARTIFACT_GALLERY_HEAD_CLASS,
  ARTIFACT_GALLERY_HEAD_LINK_CLASS,
  ARTIFACT_GALLERY_HEAD_TITLE_CLASS,
  ARTIFACT_GALLERY_ICON_SIZE,
} from "./galleryConstants";
import type { ArtifactItem } from "./types";

const HEAD_CHEVRON_SIZE = 12;

export function ArtifactTurnGallery({ items }: { items: ArtifactItem[] }) {
  const { t } = useTranslation("artifacts");
  const owner = useScopedArtifactPanelOwner();
  const sidebarOn = useArtifactDisplayPref(PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR);
  if (items.length === 0) return null;

  const [first] = items;
  if (items.length === 1 && artifactKindOf(first.fileName).kind === ARTIFACT_KIND.IMAGE) {
    return <ArtifactPreviewCard item={first} />;
  }

  const title = t("turn.summaryTitle");
  const openPanel = () =>
    useArtifactOutputStore.getState().openPanel("thread", owner ?? undefined, "artifacts");

  return (
    <section aria-label={title} data-testid="artifact-turn-gallery">
      <div className={ARTIFACT_GALLERY_HEAD_CLASS}>
        <Layers size={ARTIFACT_GALLERY_ICON_SIZE} aria-hidden="true" />
        <span className={ARTIFACT_GALLERY_HEAD_TITLE_CLASS}>{title}</span>
        <span>{t("turn.summaryCount", { n: items.length })}</span>
        {sidebarOn ? (
          <button type="button" className={ARTIFACT_GALLERY_HEAD_LINK_CLASS} onClick={openPanel}>
            {t("turn.openPanel")}
            <ChevronRight size={HEAD_CHEVRON_SIZE} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <ArtifactStrip items={items} label={t("turn.stripLabel")} />
    </section>
  );
}
