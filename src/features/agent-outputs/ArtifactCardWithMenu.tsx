import type { ReactNode } from "react";
import { ArtifactCard } from "./ArtifactCard";
import type { ArtifactItem } from "./types";
import { useArtifactLabels } from "./useArtifactCard";
import { useArtifactCardMenu } from "./useArtifactCardMenu";

/**
 * 行式产物卡：卡片本身 + 右键菜单 + 删除确认。对话里的轮末产物改用方案 C 的单张大图卡
 * 和缩略图条（`ArtifactTurnGallery`），菜单和删除确认与这里共用 `useArtifactCardMenu`。
 */
export function ArtifactCardWithMenu({ item, footer }: { item: ArtifactItem; footer?: ReactNode }) {
  const labels = useArtifactLabels();
  const { actions, openMenu, overlays } = useArtifactCardMenu(item);

  return (
    <>
      <ArtifactCard
        item={item}
        labels={labels}
        busy={actions.busy}
        footer={footer}
        onOpenWorkspace={actions.openDefault}
        onOpen={actions.open}
        onReveal={actions.reveal}
        onSaveAs={() => void actions.saveAs()}
        onInstall={actions.install}
        onSaveToProject={actions.saveToProject}
        onContextMenu={openMenu}
      />
      {overlays}
    </>
  );
}
