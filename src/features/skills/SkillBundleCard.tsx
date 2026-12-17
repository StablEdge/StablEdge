import { useState, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronUp,
  Layers,
  ListMinus,
  PackagePlus,
  Pencil,
  Trash2,
} from "../../shared/ui/icons";
import { SkillCatalogCard } from "../../components/Skills/SkillCatalogCard";
import { CATALOG_CARD_CELL_CLASS } from "../../components/Skills/catalogCardStyles";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { skillDisplayName } from "../../components/Skills/skillTypes";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import { MoreMenu, type MoreMenuItem } from "../../shared/ui/MoreMenu";
import { isSelectionToggleClick } from "../../shared/ui/selection";
import { StackedCardShell } from "../../shared/ui/StackedCardShell";
import { Switch } from "../../shared/ui/Switch";
import { PowerPackEditDialog } from "../abilities/power-pack/PowerPackEditDialog";
import { PACK_MEMBER_KIND, PACK_NAME_MAX_CHARS } from "../chat/power-pack/constants";
import { BundleRemoveMembersDialog } from "./BundleRemoveMembersDialog";
import { BundleRenameDialog } from "./BundleRenameDialog";
import { BundleUninstallDialogs } from "./BundleUninstallDialogs";
import {
  BUNDLE_BADGE_CLASS,
  BUNDLE_EXPANDED_ROW_CLASS,
  BUNDLE_PARTIAL_BADGE_CLASS,
  SKILL_DROP_KIND,
  SKILL_DROP_OK_CLASS,
} from "./skillBundleConstants";
import { bundleEnabledState, bundleSubtitleKey } from "./skillBundles";
import { dropHighlightsBundle, dropTargetAttrs, useSkillDragStore } from "./skillDrop";
import { LoadedSkillGrid } from "./LoadedSkillGrid";
import { useBundleExpanded } from "./useSkillBundles";

const ICON_SIZE = 14;
const LEADING_ICON_SIZE = 18;
/** 堆叠壳里主卡片那一层也是网格格子：合集卡跟同排的 Skill 卡一样高。 */
const STACK_CONTENT_CLASS = `relative ${CATALOG_CARD_CELL_CLASS}`;

interface SkillBundleCardProps {
  bundle: SkillBundleSummary;
  /** 已装载列表里找得到的成员（按合集顺序）。 */
  members: SkillInfo[];
  busy: boolean;
  /** 成员卡片的渲染（沿用页面的 `LoadedSkillCard`，单独启停 / 卸载走原有回调）；返回的元素自带 key。 */
  renderMember: (skill: SkillInfo) => ReactNode;
  onSetEnabled: (enabled: boolean) => void;
  onUninstall: () => Promise<unknown>;
  /** 以下三项是手动合集（Q403）的管理；结果为 `true` 表示成功。 */
  onRename: (name: string) => Promise<boolean>;
  onRemoveMembers: (skillUuids: string[]) => Promise<boolean>;
  onDissolve: () => Promise<unknown>;
}

type CardDialog = "uninstall" | "rename" | "remove" | "pack";

/** Switch 的 onClick 不阻止冒泡；开关和 ⋯ 外层拦一下，免得冒泡到卡片触发展开。 */
const stop = (event: SyntheticEvent) => event.stopPropagation();

/** Ctrl / ⌘ + 点击合集卡什么都不做（不展开、不触发按钮），绝不落回普通点击。 */
function swallowToggleClick(event: MouseEvent<HTMLElement>) {
  if (!isSelectionToggleClick(event)) return;
  event.preventDefault();
  event.stopPropagation();
}

/**
 * Skill 合集卡片：折叠时是一张堆叠卡片（标题 = 合集名，徽标「合集 · N」，部分停用时
 * 多一个「部分启用 x/N」）；卡上不列成员小标签，和同排 Skill 卡一样高，成员只在展开后
 * 在同一网格里整行列出（`col-span-full`）。底部只有启停开关和 ⋯（「卸载合集」排最后、标红）；
 * 部分启用时开关显示为关，点一下全部启用。⋯ 的改名 / 做成能力合集恒在，菜单不会为空。
 * 堆叠卡与展开区都是拖拽落点：Skill 拖上来直接并入这个合集。
 */
export function SkillBundleCard({
  bundle,
  members,
  busy,
  renderMember,
  onSetEnabled,
  onUninstall,
  onRename,
  onRemoveMembers,
  onDissolve,
}: SkillBundleCardProps) {
  const { t } = useTranslation("skills");
  const [expanded, setExpanded] = useBundleExpanded(bundle.bundleId);
  const [dialog, setDialog] = useState<CardDialog | null>(null);
  const state = bundleEnabledState(members);
  const dropOver = useSkillDragStore((s) => dropHighlightsBundle(s.drag, bundle.bundleId));
  const dropAttrs = dropTargetAttrs(SKILL_DROP_KIND.bundle, bundle.bundleId);
  const toggleLabel = expanded ? t("bundle.collapse") : t("bundle.expand");
  const memberOptions = members.flatMap((member) =>
    member.uuid ? [{ uuid: member.uuid, name: skillDisplayName(member) }] : [],
  );
  const closeOn = (ok: boolean) => {
    if (ok) setDialog(null);
  };
  const menuItems: MoreMenuItem[] = [
    {
      id: "rename",
      label: t("bundle.menu.rename"),
      icon: <Pencil size={ICON_SIZE} />,
      onSelect: () => setDialog("rename"),
    },
    {
      id: "remove",
      label: t("bundle.menu.removeMembers"),
      icon: <ListMinus size={ICON_SIZE} />,
      disabled: memberOptions.length === 0,
      onSelect: () => setDialog("remove"),
    },
    {
      id: "pack",
      label: t("powerPack.fromBundle"),
      icon: <PackagePlus size={ICON_SIZE} />,
      onSelect: () => setDialog("pack"),
    },
    {
      id: "uninstall",
      label: t("bundle.uninstall"),
      icon: <Trash2 size={ICON_SIZE} />,
      danger: true,
      onSelect: () => setDialog("uninstall"),
    },
  ];

  return (
    <>
      <div
        {...dropAttrs}
        className={
          dropOver ? `${CATALOG_CARD_CELL_CLASS} ${SKILL_DROP_OK_CLASS}` : CATALOG_CARD_CELL_CLASS
        }
        data-drop-over={dropOver ? "true" : undefined}
        data-testid={`bundle-card-${bundle.bundleId}`}
        onClickCapture={swallowToggleClick}
      >
        <StackedCardShell
          stacked={!expanded}
          className={CATALOG_CARD_CELL_CLASS}
          contentClassName={STACK_CONTENT_CLASS}
        >
          <SkillCatalogCard
            title={bundle.name}
            subtitle={t(bundleSubtitleKey(bundle.kind))}
            leading={
              <span className="mt-0.5 text-brand">
                <Layers size={LEADING_ICON_SIZE} />
              </span>
            }
            badge={
              <div className="flex items-center gap-1.5">
                {state.partial && (
                  <span className={BUNDLE_PARTIAL_BADGE_CLASS} data-testid="bundle-partial-badge">
                    {t("bundle.partial", { enabled: state.enabled, total: state.total })}
                  </span>
                )}
                <span className={BUNDLE_BADGE_CLASS}>
                  {t("bundle.badge", { count: members.length })}
                </span>
              </div>
            }
            footer={
              <>
                <span
                  role="img"
                  aria-label={toggleLabel}
                  title={toggleLabel}
                  className="mr-auto flex items-center self-center text-fg-subtle"
                >
                  {expanded ? <ChevronUp size={ICON_SIZE} /> : <ChevronDown size={ICON_SIZE} />}
                </span>
                <span className="flex items-center gap-1" onClick={stop} onKeyDown={stop}>
                  <Switch
                    size="sm"
                    checked={state.allEnabled}
                    disabled={busy}
                    onChange={() => onSetEnabled(!state.allEnabled)}
                    ariaLabel={t("cli.card.toggle", { name: bundle.name })}
                  />
                  {menuItems.length > 0 && (
                    <MoreMenu
                      label={t("bundle.menu.label")}
                      disabled={busy}
                      testId="bundle-more-menu"
                      items={menuItems}
                    />
                  )}
                </span>
              </>
            }
            onClick={() => setExpanded(!expanded)}
          />
        </StackedCardShell>
      </div>

      {expanded && (
        <div
          {...dropAttrs}
          className={`${BUNDLE_EXPANDED_ROW_CLASS}${dropOver ? ` ${SKILL_DROP_OK_CLASS}` : ""}`}
          data-testid="bundle-expanded-row"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-body font-medium text-fg-secondary">
              <Layers size={ICON_SIZE} />
              {t("bundle.memberCount", { name: bundle.name, count: members.length })}
            </span>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="text-caption text-fg-muted hover:text-fg"
            >
              {t("bundle.collapse")}
            </button>
          </div>
          <LoadedSkillGrid skills={members}>
            {members.map((member) => renderMember(member))}
          </LoadedSkillGrid>
        </div>
      )}

      {dialog === "uninstall" && (
        <BundleUninstallDialogs
          bundle={bundle}
          members={members}
          onClose={() => setDialog(null)}
          onUninstall={onUninstall}
          onDissolve={onDissolve}
        />
      )}
      {dialog === "rename" && (
        <BundleRenameDialog
          currentName={bundle.name}
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={(name) => void onRename(name).then(closeOn)}
        />
      )}
      {dialog === "pack" && (
        <PowerPackEditDialog
          pack={null}
          initialName={Array.from(bundle.name).slice(0, PACK_NAME_MAX_CHARS).join("")}
          initialMembers={[
            {
              kind: PACK_MEMBER_KIND.SKILL_BUNDLE,
              target: bundle.bundleId,
              title: bundle.name,
              installHint: null,
            },
          ]}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "remove" && (
        <BundleRemoveMembersDialog
          bundle={bundle}
          members={memberOptions}
          initialSelected={[]}
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={(uuids) => void onRemoveMembers(uuids).then(closeOn)}
        />
      )}
    </>
  );
}
