import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import type { OpenMenuGroups } from "./openMenuTypes";
import { MenuEntryIcon } from "../../../features/app-open/MenuEntryIcon";

const ERROR_CLASS = "max-w-[16rem] px-3 py-2 text-danger break-all";
const PLACEHOLDER_CLASS = "px-3 py-2 text-fg-subtle";
const DEFAULT_BADGE_CLASS = "shrink-0 rounded px-1 text-micro text-fg-subtle bg-surface-hover";

/**
 * 把打开方式菜单项渲染成按钮列表；外观由调用方给出（↗ 下拉与右键面板样式不同），
 * 执行成功后调 `close`，失败把错误留在菜单里。勾选项只切换、不关菜单。
 */
export function OpenMenuItems({
  groups,
  close,
  itemClassName,
  dividerClassName,
  iconSize,
  iconClassName,
  menuItemRole = false,
  dangerItemClassName,
  disabled = false,
  onRun,
}: {
  groups: OpenMenuGroups;
  close: () => void;
  itemClassName: string;
  dividerClassName: string;
  iconSize: number;
  iconClassName?: string;
  /** 右键面板里的项需要 `role="menuitem"`。 */
  menuItemRole?: boolean;
  /** `danger` 项的样式（如删除）。 */
  dangerItemClassName?: string;
  /** 整个菜单暂不可点（调用方忙）。 */
  disabled?: boolean;
  /** 任一项被执行前调用（如把产物记为已看过）。 */
  onRun?: () => void;
}) {
  const { t } = useTranslation("common");
  const [error, setError] = useState<string | null>(null);
  const visible = groups.filter((group) => group.length > 0);
  return (
    <>
      {visible.map((group, index) => (
        <Fragment key={group[0].id}>
          {index > 0 && <div className={dividerClassName} />}
          {group.map((entry) => {
            if (entry.toggle) {
              const toggle = entry.toggle;
              return (
                <button
                  key={entry.id}
                  type="button"
                  role={menuItemRole ? "menuitemcheckbox" : undefined}
                  aria-checked={toggle.checked}
                  data-menu-item={entry.id}
                  onClick={toggle.onToggle}
                  className={itemClassName}
                >
                  <MenuEntryIcon icon={entry.icon} size={iconSize} className={iconClassName} />
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                </button>
              );
            }
            if (entry.placeholder || !entry.run) {
              return (
                <div key={entry.id} className={PLACEHOLDER_CLASS}>
                  {entry.label}
                </div>
              );
            }
            const run = entry.run;
            return (
              <button
                key={entry.id}
                type="button"
                role={menuItemRole ? "menuitem" : undefined}
                data-menu-item={entry.id}
                data-default={entry.isDefault ? "true" : undefined}
                disabled={disabled || entry.disabled}
                onClick={() => {
                  onRun?.();
                  void (async () => {
                    try {
                      await run();
                      setError(null);
                      close();
                    } catch (e) {
                      setError(e instanceof Error ? e.message : String(e));
                    }
                  })();
                }}
                className={
                  entry.danger && dangerItemClassName ? dangerItemClassName : itemClassName
                }
              >
                <MenuEntryIcon
                  icon={entry.icon}
                  iconHtml={entry.iconHtml}
                  iconSrc={entry.iconSrc}
                  size={iconSize}
                  className={iconClassName}
                />
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.isDefault && (
                  <span className={DEFAULT_BADGE_CLASS}>{t("openWith.menu.defaultBadge")}</span>
                )}
              </button>
            );
          })}
        </Fragment>
      ))}
      {error && <div className={ERROR_CLASS}>{error}</div>}
    </>
  );
}
