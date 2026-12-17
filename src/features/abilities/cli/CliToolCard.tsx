import type { SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { SkillCatalogCard } from "../../../components/Skills/SkillCatalogCard";
import type { CliToolEntry } from "../../../generated/commands";
import { MoreMenu, type MoreMenuItem } from "../../../shared/ui/MoreMenu";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { Switch } from "../../../shared/ui/Switch";
import { canToggleCliTool, isCliToolEnabled, isNpxCliTool } from "./cliAvailability";
import { CliToolDetails, CliToolIcon } from "./CliToolDetails";
import { CliLegacyLocation, CliNpxRegistration } from "./CliToolExtras";
import {
  CLI_CARD_MENU,
  CLI_CARD_WRAPPER_CLASS,
  CLI_STATUS_NOT_FOUND,
  CLI_STATUS_TONE,
  type CliCardMenuAction,
} from "./constants";

export interface CliToolCardProps {
  tool: CliToolEntry;
  busy: boolean;
  onToggle: (next: boolean) => void;
  onMenu: (action: CliCardMenuAction) => void;
  /** 点卡片：原地打开这一项的弹窗（开关和 ⋯ 不冒泡到这里）。 */
  onOpen: () => void;
}

const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * 能力页 › CLI 的条目卡片：外壳复用技能卡片；只有状态可用（已安装 / 按需下载）的条目才能
 * 打开开关。npx 条目只读展示登记信息；本机找不到 npx（not_found）时提示需要 Node；
 * 装在内置运行时里的条目提示重新安装到新位置。
 */
export function CliToolCard({ tool, busy, onToggle, onMenu, onOpen }: CliToolCardProps) {
  const { t } = useTranslation("skills");
  const toggleable = canToggleCliTool(tool);
  const npx = isNpxCliTool(tool);
  const hint = toggleable
    ? null
    : npx && tool.status === CLI_STATUS_NOT_FOUND
      ? t("cli.npx.needsNode")
      : t("cli.card.enableBlocked");
  const entries: readonly (Omit<MoreMenuItem, "id" | "onSelect"> & { id: CliCardMenuAction })[] = [
    { id: CLI_CARD_MENU.EDIT, label: t("cli.card.menu.edit") },
    { id: CLI_CARD_MENU.REDETECT, label: t("cli.card.menu.redetect"), disabled: busy },
    { id: CLI_CARD_MENU.DELETE, label: t("cli.card.menu.delete"), danger: true, disabled: busy },
  ];
  const menuItems: MoreMenuItem[] = entries.map((item) => ({
    ...item,
    onSelect: () => onMenu(item.id),
  }));

  return (
    <div data-testid="cli-tool-card" data-tool-name={tool.name} className={CLI_CARD_WRAPPER_CLASS}>
      <SkillCatalogCard
        title={tool.name}
        subtitle={t(`cli.source.${tool.source}`)}
        leading={<CliToolIcon />}
        onClick={onOpen}
        badge={
          <StatusTag tone={CLI_STATUS_TONE[tool.status]}>
            {t(`cli.status.${tool.status}`)}
          </StatusTag>
        }
        meta={
          <CliToolDetails
            summary={tool.summary ?? ""}
            version={tool.version ?? null}
            path={tool.path ?? null}
            secretEnvNames={tool.secretEnvNames ?? []}
            extra={
              <>
                <CliNpxRegistration
                  npxSpec={tool.npxSpec}
                  npxIgnoreScripts={tool.npxIgnoreScripts}
                />
                <CliLegacyLocation inBundledRuntime={tool.inBundledRuntime} />
              </>
            }
          />
        }
        footer={
          <>
            <span className="mr-auto self-center text-caption text-fg-subtle">{hint}</span>
            <span className="flex items-center gap-1" onClick={stop} onKeyDown={stop}>
              <Switch
                checked={isCliToolEnabled(tool)}
                disabled={busy || !toggleable}
                onChange={onToggle}
                ariaLabel={t("cli.card.toggle", { name: tool.name })}
                size="sm"
              />
              <MoreMenu label={t("cli.card.more", { name: tool.name })} items={menuItems} />
            </span>
          </>
        }
      />
    </div>
  );
}
