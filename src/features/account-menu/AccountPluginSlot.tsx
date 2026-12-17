import { useSyncExternalStore } from "react";
import {
  ExternalLink,
  FileText,
  Layers,
  Puzzle,
  Scan,
  Settings2,
  type LucideIcon,
} from "../../shared/ui/icons";

import type { AccountMenuIconName } from "./constants";
import {
  listAccountMenuContributions,
  subscribeAccountMenuContributions,
} from "./accountMenuContributions";
import { logger } from "../../platform/log";
import { PluginProfileItems } from "../plugin-pages";

const ICON_MAP: Record<AccountMenuIconName, LucideIcon> = {
  puzzle: Puzzle,
  scan: Scan,
  "file-text": FileText,
  "settings-2": Settings2,
  "external-link": ExternalLink,
  layers: Layers,
};

export interface AccountPluginSlotProps {
  onItemSelect: () => void;
}

/**
 * 插件扩展槽：先放 manifest `profile_items[]` 声明的插件信息条项（任务三十九 39-3），
 * 再放宿主侧声明式注册的贡献项。两者都由宿主 React 渲染、不嵌 iframe，动作异常隔离。
 */
export function AccountPluginSlot({ onItemSelect }: AccountPluginSlotProps) {
  return (
    <>
      <PluginProfileItems onItemSelect={onItemSelect} />
      <HostContributionItems onItemSelect={onItemSelect} />
    </>
  );
}

function HostContributionItems({ onItemSelect }: AccountPluginSlotProps) {
  const items = useSyncExternalStore(
    subscribeAccountMenuContributions,
    listAccountMenuContributions,
    listAccountMenuContributions,
  );

  if (items.length === 0) return null;

  return (
    <div className="border-t border-line py-1">
      {items.map((item) => {
        const Icon = item.icon ? ICON_MAP[item.icon] : Puzzle;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              try {
                void Promise.resolve(item.onSelect()).catch((error: unknown) => {
                  logger.warn("account menu contribution action failed", {
                    contributionId: item.id,
                    error,
                  });
                });
              } catch (error: unknown) {
                logger.warn("account menu contribution action failed", {
                  contributionId: item.id,
                  error,
                });
              }
              onItemSelect();
            }}
            className="flex w-full items-center gap-3 px-3 py-2 text-body text-sidebar transition-colors hover:bg-surface-hover hover:text-sidebar-hover"
          >
            <Icon size={18} className="shrink-0" />
            <span className="min-w-0 truncate">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
