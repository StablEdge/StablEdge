/**
 * 「/」菜单行的行首部件：插件图标（有自带图标的画图，否则画积木）、种类图标，以及名字里
 * 命中过滤词那一段的高亮。
 */
import { useEffect, useState } from "react";
import { Blocks } from "../../../../shared/ui/icons";
import { SKILL_MENU_ICON_CLASS } from "../../../../components/Chat/SkillSuggestMenu";
import { CAP_MENU_MARK_CLASS, CAP_MENU_PLUGIN_IMG_CLASS } from "./capabilityMenuClasses";
import { CAPABILITY_MENU_KIND_ICON } from "./capabilityMenuIcons";
import type { CapabilityMenuKind } from "./capabilityMenuRows";
import {
  loadPluginIconUrl,
  pluginRecordHasIcon,
  useCapabilitySnapshotStore,
} from "../catalog/capabilitySnapshotStore";

export const ROW_ICON_SIZE = 16;

/** 名字里命中过滤词的那一段高亮。 */
export function HighlightedName({ name, query }: { name: string; query: string }) {
  const at = query ? name.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return <>{name}</>;
  return (
    <>
      {name.slice(0, at)}
      <mark className={CAP_MENU_MARK_CLASS}>{name.slice(at, at + query.length)}</mark>
      {name.slice(at + query.length)}
    </>
  );
}

export function PluginRowIcon({ pluginId, className }: { pluginId: string; className: string }) {
  const record = useCapabilitySnapshotStore((s) => s.plugins.find((p) => p.plugin_id === pluginId));
  const hasIcon = record ? pluginRecordHasIcon(record) : false;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!hasIcon) return;
    let alive = true;
    void loadPluginIconUrl(pluginId).then((next) => {
      if (alive) setUrl(next);
    });
    return () => {
      alive = false;
    };
  }, [hasIcon, pluginId]);
  if (hasIcon && url) {
    return (
      <img
        src={url}
        alt=""
        draggable={false}
        className={`${CAP_MENU_PLUGIN_IMG_CLASS} ${className}`}
      />
    );
  }
  return <Blocks size={ROW_ICON_SIZE} className={`${SKILL_MENU_ICON_CLASS} ${className}`} />;
}

export function RowKindIcon({ kind, className }: { kind: CapabilityMenuKind; className: string }) {
  const Icon = CAPABILITY_MENU_KIND_ICON[kind];
  return <Icon size={ROW_ICON_SIZE} className={`${SKILL_MENU_ICON_CLASS} ${className}`} />;
}
