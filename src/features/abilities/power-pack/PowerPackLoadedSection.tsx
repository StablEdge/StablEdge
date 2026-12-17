import { useTranslation } from "react-i18next";
import { Layers } from "../../../shared/ui/icons";
import { PACK_I18N } from "../../chat/power-pack/constants";
import { usePowerPacks } from "../../chat/power-pack/powerPackStore";
import { ABILITY_CATALOG_GRID_CLASS } from "../../skills/AbilityCatalogPrimitives";
import {
  ABILITY_LOADED_HEADING_ICON_SIZE,
  AbilityLoadedHeading,
} from "../../skills/AbilityLoadedHeading";
import { PowerPackCard } from "./PowerPackCard";
import { PowerPackActionError, PowerPackDialogs } from "./PowerPackDialogs";
import { usePowerPackCardActions } from "./usePowerPackCardActions";

/**
 * 「已装载 › 全部」里的能力合集（功力包）区块：列出本机全部能力合集，数据与「/」菜单、
 * 「能力合集」页签同一份（`powerPackStore`）。卡片和页签里同一张：点卡片就地打开编辑弹窗，
 * ⋯ 里置顶 / 复制 / 导出 / 删除，不先跳页。新建 / 导入留在「能力合集」页签。
 * 还没读到或列表为空时整块不渲染（首读完成前快照就是空表）。
 */
export function PowerPackLoadedSection() {
  const { t } = useTranslation("skills");
  const packs = usePowerPacks();
  const actions = usePowerPackCardActions();
  if (packs.length === 0) return null;

  return (
    <section className="space-y-4" data-testid="power-pack-loaded-section">
      <AbilityLoadedHeading
        icon={<Layers size={ABILITY_LOADED_HEADING_ICON_SIZE} />}
        label={t(`${PACK_I18N}tab`)}
      />
      <PowerPackActionError error={actions.error} />
      <div className={ABILITY_CATALOG_GRID_CLASS}>
        {packs.map((pack) => (
          <PowerPackCard
            key={pack.packId}
            pack={pack}
            busy={actions.busyId === pack.packId}
            highlighted={false}
            onAction={(action) => actions.onAction(pack, action)}
            onTogglePin={() => actions.togglePin(pack)}
          />
        ))}
      </div>
      <PowerPackDialogs actions={actions} />
    </section>
  );
}
