import { useEffect } from "react";
import { Layers, Plus, Upload } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { requestAbilityFocus } from "../../../stores/abilityFocusRequestStore";
import { PACK_I18N } from "../../chat/power-pack/constants";
import {
  ensurePowerPacksFresh,
  usePowerPackStore,
  usePowerPacks,
} from "../../chat/power-pack/powerPackStore";
import {
  ABILITY_CATALOG_GRID_CLASS,
  AbilityCatalogLoading,
} from "../../skills/AbilityCatalogPrimitives";
import {
  ABILITY_LOADED_HEADING_ICON_SIZE,
  AbilityLoadedHeading,
} from "../../skills/AbilityLoadedHeading";
import { usePackFocusStore } from "./packRules";
import { PowerPackCard } from "./PowerPackCard";
import { PowerPackActionError, PowerPackDialogs } from "./PowerPackDialogs";
import { usePowerPackCardActions } from "./usePowerPackCardActions";

const EMPTY_ICON_SIZE = 40;
const TOOLBAR_ICON_SIZE = 14;

/**
 * 能力页「功力包」分区（已装载与能力中心共用）：列出本机全部功力包，新建、导入、编辑、置顶、
 * 复制、导出、删除。数据与「/」菜单同一份（`powerPackStore`），这里改完菜单立刻看到。
 */
export function PowerPackSection() {
  const { t } = useTranslation("skills");
  const packs = usePowerPacks();
  const loaded = usePowerPackStore((state) => state.loadedAt !== null);
  const focusedId = usePackFocusStore((state) => state.packId);
  const actions = usePowerPackCardActions();

  useEffect(() => {
    void ensurePowerPacksFresh();
    return () => usePackFocusStore.getState().focus(null);
  }, []);

  useEffect(() => {
    if (!focusedId) return;
    document
      .querySelector(`[data-pack-id="${CSS.escape(focusedId)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [focusedId, packs.length]);

  const toolbar = (
    <div className="flex items-center gap-2">
      <ActionButton
        variant={ACTION_BUTTON_VARIANT.GHOST}
        onClick={() => actions.openDialog({ kind: "import" })}
      >
        <Upload size={TOOLBAR_ICON_SIZE} />
        {t(`${PACK_I18N}import.open`)}
      </ActionButton>
      <ActionButton
        variant={ACTION_BUTTON_VARIANT.PRIMARY}
        onClick={() => actions.openDialog({ kind: "edit", pack: null })}
      >
        <Plus size={TOOLBAR_ICON_SIZE} />
        {t(`${PACK_I18N}create`)}
      </ActionButton>
    </div>
  );

  return (
    <section className="space-y-4" data-testid="power-pack-section">
      <div className="flex items-center justify-between gap-3">
        <AbilityLoadedHeading
          icon={<Layers size={ABILITY_LOADED_HEADING_ICON_SIZE} />}
          label={t(`${PACK_I18N}tab`)}
        />
        {toolbar}
      </div>
      <p className="text-caption text-fg-subtle">{t(`${PACK_I18N}intro`)}</p>
      <p className="text-caption text-fg-subtle">{t(`${PACK_I18N}bundleHint`)}</p>
      <PowerPackActionError error={actions.error} />
      {!loaded && packs.length === 0 ? (
        <AbilityCatalogLoading />
      ) : packs.length === 0 ? (
        <EmptyState
          icon={<Layers size={EMPTY_ICON_SIZE} strokeWidth={1.5} />}
          title={t(`${PACK_I18N}empty.title`)}
          description={t(`${PACK_I18N}empty.desc`)}
          action={
            // Skill 合集和能力合集容易弄混：空着时给一条去「已装载 › Skills」的路（id 为空只落到该域）。
            <ActionButton
              variant={ACTION_BUTTON_VARIANT.GHOST}
              onClick={() => requestAbilityFocus("skill", "")}
            >
              {t(`${PACK_I18N}empty.goSkills`)}
            </ActionButton>
          }
        />
      ) : (
        <div className={ABILITY_CATALOG_GRID_CLASS}>
          {packs.map((pack) => (
            <PowerPackCard
              key={pack.packId}
              pack={pack}
              busy={actions.busyId === pack.packId}
              highlighted={focusedId === pack.packId}
              onAction={(action) => actions.onAction(pack, action)}
              onTogglePin={() => actions.togglePin(pack)}
            />
          ))}
        </div>
      )}
      <PowerPackDialogs actions={actions} />
    </section>
  );
}
