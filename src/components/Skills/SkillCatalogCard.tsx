import type { ReactNode } from "react";
import { CheckCircle2, Loader2, Plus, Trash2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ThirdpartySkillItem } from "../../generated/commands";
import { useAbilityRing } from "../../features/skills/abilityRing";
import {
  ACTION_BTN_CLASS,
  CATALOG_CARD_BODY_CLASS,
  CATALOG_CARD_CLASS,
  CATALOG_CARD_DIM_CLASS,
  CATALOG_CARD_INTERACTIVE_CLASS,
  CATALOG_CARD_SELECTED_CLASS,
  CATALOG_CLAMP_TEXT_CLASS,
  CATALOG_TRUNCATE_CLASS,
} from "./catalogCardStyles";
import type { MarketplaceItem } from "./skillTypes";

// 外框与按钮样式在 `catalogCardStyles.ts`（远端控制卡片也用同一份）；这里转出，旧的导入路径不变。
export { ACTION_BTN_CLASS, CATALOG_CARD_CLASS };
const ACTION_BTN_DISABLED_CLASS =
  "flex items-center gap-1.5 rounded-lg bg-surface-card-control px-3 py-1.5 text-body text-fg-muted opacity-70";

/** 非已装载页：默认显示「已安装」，悬停切换为「卸载」。 */
function InstalledHoverUninstallButton({
  uninstalling,
  onUninstall,
}: {
  uninstalling?: boolean;
  onUninstall: () => void;
}) {
  const { t } = useTranslation("skills");

  if (uninstalling) {
    return (
      <button type="button" disabled className={ACTION_BTN_DISABLED_CLASS}>
        <Loader2 size={14} className="animate-spin" /> {t("action.uninstall")}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onUninstall}
      className={`group/btn ${ACTION_BTN_DISABLED_CLASS} cursor-pointer hover:bg-danger-soft hover:text-danger`}
    >
      <span className="flex items-center gap-1.5 group-hover/btn:hidden">
        <CheckCircle2 size={14} /> {t("marketplace.installed")}
      </span>
      <span className="hidden items-center gap-1.5 group-hover/btn:flex">
        <Trash2 size={14} /> {t("action.uninstall")}
      </span>
    </button>
  );
}

type SkillCatalogCardProps = {
  title: string;
  subtitle?: ReactNode;
  /** 标题左侧的图标槽（插件卡片用；尺寸由调用方决定）。 */
  leading?: ReactNode;
  badge?: ReactNode;
  meta?: ReactNode;
  footer?: ReactNode;
  onClick?: () => void;
  /** 刚装上的能力：套一圈彩虹光，让用户在满屏卡片里认出新的那张。 */
  highlighted?: boolean;
  /** 停用 / 暂停：上半变淡，底部操作区保持清楚（远端控制卡片用）。 */
  dim?: boolean;
  /** 多选选中（已装载页 Ctrl / ⌘ + 点击）。 */
  selected?: boolean;
};

/** 第三方库卡片视觉基准：标题 + 副标题 + 右上徽标 + 元信息 + 底部操作。 */
export function SkillCatalogCard({
  title,
  subtitle,
  leading,
  badge,
  meta,
  footer,
  onClick,
  highlighted,
  dim,
  selected,
}: SkillCatalogCardProps) {
  const interactive = Boolean(onClick);
  const ring = useAbilityRing(highlighted);

  return (
    <div
      role={interactive ? "button" : undefined}
      aria-label={interactive ? title : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick?.();
              }
            }
          : undefined
      }
      data-highlighted={highlighted ? "true" : undefined}
      data-dim={dim ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      style={ring.style}
      className={`${selected ? CATALOG_CARD_SELECTED_CLASS : CATALOG_CARD_CLASS}${interactive ? ` ${CATALOG_CARD_INTERACTIVE_CLASS}` : ""}${ring.className}`}
    >
      <div
        className={
          dim ? `${CATALOG_CARD_BODY_CLASS} ${CATALOG_CARD_DIM_CLASS}` : CATALOG_CARD_BODY_CLASS
        }
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            {leading}
            <div className="min-w-0">
              <h3 className="truncate text-body font-medium text-fg-secondary">{title}</h3>
              {subtitle && <p className="truncate text-caption text-fg-subtle">{subtitle}</p>}
            </div>
          </div>
          {badge && <div className="shrink-0">{badge}</div>}
        </div>
        {meta}
      </div>
      {footer && <div className="mt-4 flex justify-end gap-2">{footer}</div>}
    </div>
  );
}

/** 技能市场卡片。 */
export function MarketplaceSkillCard({
  item,
  onInstall,
  onUninstall,
  installing,
  uninstalling,
  installedUids,
}: {
  item: MarketplaceItem;
  onInstall: (uid: string) => void;
  onUninstall?: (uid: string) => void;
  installing: boolean;
  uninstalling?: boolean;
  installedUids: Set<string>;
}) {
  const { t } = useTranslation("skills");
  const alreadyInstalled = installedUids.has(item.uid);

  return (
    <SkillCatalogCard
      title={item.name || item.slug}
      subtitle={
        item.owner_name ? t("ownerBy", { name: item.owner_name }) : item.scope_type || undefined
      }
      badge={
        <span className="rounded-full bg-surface-card-control px-2 py-0.5 text-micro text-fg-muted">
          {t("marketplace.installCount", { count: item.install_count })}
        </span>
      }
      meta={
        <p className={`${CATALOG_CLAMP_TEXT_CLASS} text-caption text-fg-muted`}>
          {item.description || t("noDescription")}
        </p>
      }
      footer={
        alreadyInstalled ? (
          <InstalledHoverUninstallButton
            uninstalling={uninstalling}
            onUninstall={() => onUninstall?.(item.uid)}
          />
        ) : (
          <button
            type="button"
            onClick={() => onInstall(item.uid)}
            disabled={installing}
            className={ACTION_BTN_CLASS}
          >
            {installing ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            {t("action.installBtn")}
          </button>
        )
      }
    />
  );
}

/** 第三方库搜索结果卡片。 */
export function ThirdpartySkillCard({
  item,
  installed,
  installing,
  uninstalling,
  onInstall,
  onUninstall,
}: {
  item: ThirdpartySkillItem;
  installed: boolean;
  installing: boolean;
  uninstalling?: boolean;
  onInstall: (item: ThirdpartySkillItem) => void;
  onUninstall?: () => void;
}) {
  const { t } = useTranslation("skills");

  return (
    <SkillCatalogCard
      title={item.name}
      subtitle={item.source}
      badge={
        <span className="rounded-full bg-surface-card-control px-2 py-0.5 text-micro text-fg-muted">
          {t("thirdparty.installs", { count: item.installs })}
        </span>
      }
      meta={
        <a
          href={item.url}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={item.url}
          className={`block ${CATALOG_TRUNCATE_CLASS} text-caption text-fg-muted transition-colors hover:text-fg`}
        >
          {item.url}
        </a>
      }
      footer={
        installed ? (
          <InstalledHoverUninstallButton
            uninstalling={uninstalling}
            onUninstall={() => onUninstall?.()}
          />
        ) : (
          <button
            type="button"
            onClick={() => onInstall(item)}
            disabled={installing}
            className={ACTION_BTN_CLASS}
          >
            {installing ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            {t("action.installBtn")}
          </button>
        )
      }
    />
  );
}
