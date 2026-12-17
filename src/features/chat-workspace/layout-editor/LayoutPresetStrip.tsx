import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { PREF_KEY_CHAT_WORKSPACE_PROFILES } from "../../../components/Layout/layoutPrefs";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import {
  profileRoot,
  readCustomLayoutProfiles,
  type CustomLayoutProfile,
} from "../../../stores/workspaceLayoutProfiles";
import {
  OFFICIAL_WORKSPACE_LAYOUT_IDS,
  officialPaneHidden,
  officialWorkspaceLayout,
} from "../../../stores/workspaceLayoutPresets";
import type { WorkspaceNode } from "../../../stores/workspaceLayoutTree";
import type { ChatPaneHiddenFlags } from "../chatPaneVisibility";
import { OFFICIAL_LAYOUT_PRESET_LABEL_KEY } from "../layoutPresetMeta";
import {
  LAYOUT_PRESET_CHIP_ACTIVE_CLASS,
  LAYOUT_PRESET_CHIP_CLASS,
  LAYOUT_PRESET_CHIP_IDLE_CLASS,
} from "./constants";
import { LayoutThumbnail } from "./LayoutThumbnail";
import type { LayoutDraft } from "./useLayoutDraft";

interface PresetChipModel {
  key: string;
  label: string;
  root: WorkspaceNode;
  hidden: ChatPaneHiddenFlags;
  active: boolean;
  onPick: () => void;
}

/**
 * 编辑页顶部的预设横排：缩略图 + 名称，官方在前、自定义在后。
 *
 * 当前预设整块稍稍提亮；选定后又改过的，名称后面带「未保存」。
 */
export function LayoutPresetStrip({ draft }: { draft: LayoutDraft }) {
  const { t } = useTranslation("workspace");
  // 只为订阅：预设列表变化（保存 / 删除）时重渲。
  useUiPreferences((state) => state.values[PREF_KEY_CHAT_WORKSPACE_PROFILES]);
  const profiles = readCustomLayoutProfiles(useUiPreferences.getState().values);
  const officialTrees = useMemo(
    () => OFFICIAL_WORKSPACE_LAYOUT_IDS.map((id) => ({ id, root: officialWorkspaceLayout(id) })),
    [],
  );
  const { source, applyOfficial, applyCustom } = draft;

  const chips: PresetChipModel[] = [
    ...officialTrees.map(({ id, root }) => ({
      key: `official:${id}`,
      label: t(OFFICIAL_LAYOUT_PRESET_LABEL_KEY[id]),
      root,
      hidden: officialPaneHidden(id),
      active: source?.kind === "official" && source.id === id,
      onPick: () => applyOfficial(id),
    })),
    ...profiles.flatMap((profile: CustomLayoutProfile) => {
      const root = profileRoot(profile);
      if (!root) return [];
      return [
        {
          key: `custom:${profile.id}`,
          label: profile.name,
          root,
          hidden: profile.panes?.hidden ?? draft.hidden,
          active: source?.kind === "custom" && source.id === profile.id,
          onPick: () => applyCustom(profile),
        },
      ];
    }),
  ];

  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto"
      role="listbox"
      aria-label={t("layoutEditor.presets")}
    >
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          role="option"
          aria-selected={chip.active}
          title={chip.label}
          onClick={chip.onPick}
          className={`${LAYOUT_PRESET_CHIP_CLASS} ${
            chip.active ? LAYOUT_PRESET_CHIP_ACTIVE_CLASS : LAYOUT_PRESET_CHIP_IDLE_CLASS
          }`}
        >
          <LayoutThumbnail root={chip.root} hidden={chip.hidden} />
          <span className="truncate">{chip.label}</span>
          {chip.active && draft.modified && (
            <span className="text-fg-muted">{t("layoutEditor.unsaved")}</span>
          )}
        </button>
      ))}
    </div>
  );
}
