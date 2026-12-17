import type { SyntheticEvent } from "react";
import { Copy, Download, Layers, Pencil, Pin, PinOff, Trash2 } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { SkillCatalogCard } from "../../../components/Skills/SkillCatalogCard";
import {
  CATALOG_CARD_CELL_CLASS,
  CATALOG_CLAMP_TEXT_CLASS,
} from "../../../components/Skills/catalogCardStyles";
import type { PowerPack } from "../../../platform/powerPack";
import { MoreMenu, type MoreMenuItem } from "../../../shared/ui/MoreMenu";
import { PACK_I18N, PACK_I18N_KIND, PACK_SOURCE_IMPORTED } from "../../chat/power-pack/constants";
import { BUNDLE_BADGE_CLASS, BUNDLE_MEMBER_CHIP_CLASS } from "../../skills/skillBundleConstants";
import { packMemberKey } from "./packCandidates";

const ICON_SIZE = 14;
const LEADING_ICON_SIZE = 18;
/** 卡片上直接列出的成员数，其余折成「另 N 项」。 */
const PREVIEW_MEMBER_COUNT = 4;

export type PackCardAction = "edit" | "duplicate" | "export" | "delete";

export interface PowerPackCardProps {
  pack: PowerPack;
  highlighted: boolean;
  busy: boolean;
  onAction: (action: PackCardAction) => void;
  onTogglePin: () => void;
}

// ⋯ 经 portal 渲染，React 事件仍沿组件树冒到卡片上；外层再拦一次，免得误开编辑弹窗。
const stop = (event: SyntheticEvent) => event.stopPropagation();

/** ⋯ 菜单：编辑 / 置顶·取消置顶 / 复制 / 导出 / 删除（危险项放最后）。 */
function usePackMenuItems({
  pack,
  onAction,
  onTogglePin,
}: Pick<PowerPackCardProps, "pack" | "onAction" | "onTogglePin">): MoreMenuItem[] {
  const { t } = useTranslation("skills");
  return [
    {
      id: "edit",
      label: t(`${PACK_I18N}card.edit`),
      icon: <Pencil size={ICON_SIZE} />,
      onSelect: () => onAction("edit"),
    },
    {
      id: "pin",
      label: t(pack.pinned ? `${PACK_I18N}card.unpin` : `${PACK_I18N}card.pin`),
      icon: pack.pinned ? <PinOff size={ICON_SIZE} /> : <Pin size={ICON_SIZE} />,
      onSelect: onTogglePin,
    },
    {
      id: "duplicate",
      label: t(`${PACK_I18N}card.duplicate`),
      icon: <Copy size={ICON_SIZE} />,
      onSelect: () => onAction("duplicate"),
    },
    {
      id: "export",
      label: t(`${PACK_I18N}card.export`),
      icon: <Download size={ICON_SIZE} />,
      onSelect: () => onAction("export"),
    },
    {
      id: "delete",
      label: t(`${PACK_I18N}card.delete`),
      icon: <Trash2 size={ICON_SIZE} />,
      danger: true,
      onSelect: () => onAction("delete"),
    },
  ];
}

/** 一张能力合集（功力包）卡片：名字、来源、成员预览；点卡片就地编辑，底部只留 ⋯。 */
export function PowerPackCard({
  pack,
  highlighted,
  busy,
  onAction,
  onTogglePin,
}: PowerPackCardProps) {
  const { t } = useTranslation("skills");
  const menuItems = usePackMenuItems({ pack, onAction, onTogglePin });
  const preview = pack.members.slice(0, PREVIEW_MEMBER_COUNT);
  const hidden = pack.members.length - preview.length;
  const subtitle =
    pack.source === PACK_SOURCE_IMPORTED
      ? t(`${PACK_I18N}card.sourceImported`)
      : t(`${PACK_I18N}card.sourceUser`);

  return (
    <div
      data-testid="power-pack-card"
      data-pack-id={pack.packId}
      className={CATALOG_CARD_CELL_CLASS}
    >
      <SkillCatalogCard
        title={pack.name}
        subtitle={subtitle}
        highlighted={highlighted}
        onClick={() => onAction("edit")}
        leading={
          <span className="mt-0.5 text-brand">
            <Layers size={LEADING_ICON_SIZE} />
          </span>
        }
        badge={
          <div className="flex items-center gap-1.5">
            {pack.pinned && <Pin size={ICON_SIZE} className="text-fg-subtle" aria-hidden />}
            <span className={BUNDLE_BADGE_CLASS}>
              {t(`${PACK_I18N}card.badge`, { count: pack.members.length })}
            </span>
          </div>
        }
        meta={
          <div className="space-y-2">
            {pack.description && (
              <p className={`${CATALOG_CLAMP_TEXT_CLASS} text-caption text-fg-muted`}>
                {pack.description}
              </p>
            )}
            <div className="flex flex-wrap gap-1.5">
              {preview.map((member) => (
                <span
                  key={packMemberKey(member)}
                  className={BUNDLE_MEMBER_CHIP_CLASS}
                  title={t(`${PACK_I18N_KIND}${member.kind}`)}
                >
                  {member.title || member.target}
                </span>
              ))}
              {hidden > 0 && (
                <span className={BUNDLE_MEMBER_CHIP_CLASS}>
                  {t(`${PACK_I18N}card.more`, { count: hidden })}
                </span>
              )}
            </div>
          </div>
        }
        footer={
          <span className="flex items-center" onClick={stop} onKeyDown={stop}>
            <MoreMenu
              label={t(`${PACK_I18N}card.menu`)}
              disabled={busy}
              testId="power-pack-more-menu"
              items={menuItems}
            />
          </span>
        }
      />
    </div>
  );
}
