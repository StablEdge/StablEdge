import {
  Check,
  ChevronDown,
  LayoutDashboard,
  LayoutTemplate,
  Save,
  Trash2,
} from "../../shared/ui/icons";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { NamePromptModal } from "../../components/Layout/projectFiles/NamePromptModal";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import {
  PREF_KEY_CHAT_WORKSPACE_CUSTOM_LAYOUT,
  PREF_KEY_CHAT_WORKSPACE_PROFILES,
} from "../../components/Layout/layoutPrefs";
import { useEditorStore } from "../../stores/editorStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  deleteCustomLayoutProfile,
  profileRoot,
  readCustomLayoutProfiles,
  upsertCustomLayoutProfile,
  type CustomLayoutProfile,
} from "../../stores/workspaceLayoutProfiles";
import {
  OFFICIAL_WORKSPACE_LAYOUT_IDS,
  officialLayoutTabKindPane,
  officialPaneHidden,
  officialWorkspaceLayout,
  type OfficialWorkspaceLayoutId,
} from "../../stores/workspaceLayoutPresets";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { applyWorkspaceLayoutSnapshot } from "./applyWorkspaceLayoutSnapshot";
import { readChatPaneHiddenFlags } from "./chatPaneVisibility";
import { useLayoutEditStore } from "./layoutEditStore";
import { OFFICIAL_LAYOUT_PRESET_ICON, OFFICIAL_LAYOUT_PRESET_LABEL_KEY } from "./layoutPresetMeta";
import {
  TITLEBAR_BUTTON_ICON_SIZE,
  TITLEBAR_CHEVRON_SIZE,
  TITLEBAR_TEXT_BUTTON_CLASS,
} from "../../shared/ui/titlebarButtonStyles";
import { usePaneVisibilityItems } from "./usePaneVisibilityItems";
import { ChatLayoutMenuSection } from "./ChatLayoutMenuSection";
import {
  LAYOUT_MENU_CHECK_ICON_SIZE,
  LAYOUT_MENU_DIVIDER_CLASS as MENU_DIVIDER,
  LAYOUT_MENU_ICON_SIZE as MENU_ICON_SIZE,
  LAYOUT_MENU_PANEL_STYLE,
  LAYOUT_MENU_ROW_CLASS as MENU_ROW,
  LAYOUT_MENU_SECTION_CLASS as MENU_SECTION,
} from "./layoutMenuStyles";

const SAVED_FEEDBACK_MS = 1_500;
/** 下拉宽度见 LAYOUT_MENU_PANEL_WIDTH_PX：固定 px，放得下「对话布局」分区里一排四个分段选项。 */
const MENU_PANEL_CLASS =
  "z-[220] rounded-lg border border-border bg-surface-elevated p-1 shadow-lg";

/**
 * 顶栏右侧的布局下拉：各栏显隐、对话布局（宽度 / 字体 / 字号）、官方 / 自定义预设、编辑布局、
 * 保存当前布局。
 *
 * 最大化与窗口化统一走这一个下拉，不再在宽窗口下把显隐和编辑按钮平铺成图标。
 */
export function WorkspaceLayoutPresetControls() {
  const { t } = useTranslation("workspace");
  const paneItems = usePaneVisibilityItems();
  const layoutEditing = useLayoutEditStore((s) => s.editing);
  const toggleLayoutEdit = useLayoutEditStore((s) => s.toggle);
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [naming, setNaming] = useState(false);
  const profilesRaw = useUiPreferences((state) => state.values[PREF_KEY_CHAT_WORKSPACE_PROFILES]);
  const legacyRaw = useUiPreferences(
    (state) => state.values[PREF_KEY_CHAT_WORKSPACE_CUSTOM_LAYOUT],
  );
  const profiles = useMemo(
    () => readCustomLayoutProfiles(useUiPreferences.getState().values),
    [profilesRaw, legacyRaw],
  );

  const beginSave = () => {
    setOpen(false);
    setNaming(true);
  };

  // 存的是「此刻工作区完整长什么样」：树（含开着的插件块）+ 终端等标签的固定位置 +
  // 三栏显隐。少存一样，切回来就得手动补一遍，预设也就没什么用了。
  const confirmSave = (name: string) => {
    upsertCustomLayoutProfile({
      name,
      root: useWorkspaceLayoutStore.getState().root,
      tabKindPane: useEditorStore.getState().tabKindPane,
      panes: { hidden: readChatPaneHiddenFlags() },
    });
    setNaming(false);
    setSaved(true);
    window.setTimeout(() => setSaved(false), SAVED_FEEDBACK_MS);
  };

  const applyCustom = (profile: CustomLayoutProfile) => {
    const root = profileRoot(profile);
    if (root) applyWorkspaceLayoutSnapshot(root, profile.tabKindPane, profile.panes);
    setOpen(false);
  };

  // 官方预设同时重置显隐，避免布局树与三栏显隐状态互相冲突。
  const applyOfficial = (id: OfficialWorkspaceLayoutId) => {
    applyWorkspaceLayoutSnapshot(officialWorkspaceLayout(id), officialLayoutTabKindPane(id), {
      hidden: officialPaneHidden(id),
    });
    setOpen(false);
  };

  const defaultSaveName = t("layoutPreset.defaultName", { index: profiles.length + 1 });
  const editLabel = layoutEditing ? t("layoutEdit.exit") : t("layoutEdit.enter");

  return (
    <div data-window-control="true" className="flex h-7 items-center">
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        placement="bottom-end"
        offset={4}
        role="menu"
        className={MENU_PANEL_CLASS}
        style={LAYOUT_MENU_PANEL_STYLE}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            className={TITLEBAR_TEXT_BUTTON_CLASS}
            title={t("layoutPreset.choose")}
            aria-label={t("layoutPreset.choose")}
            aria-expanded={open}
            aria-haspopup="menu"
          >
            {saved ? (
              <Check size={TITLEBAR_BUTTON_ICON_SIZE} className="shrink-0 text-success" />
            ) : (
              <LayoutDashboard size={TITLEBAR_BUTTON_ICON_SIZE} className="shrink-0" />
            )}
            <span>{t("layoutPreset.button")}</span>
            <ChevronDown size={TITLEBAR_CHEVRON_SIZE} className="-ml-0.5 shrink-0" />
          </button>
        )}
      >
        <div className={MENU_SECTION}>{t("layoutPreset.panesSection")}</div>
        {paneItems.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitemcheckbox"
            aria-checked={item.visible}
            className={MENU_ROW}
            onClick={item.toggle}
            title={item.actionLabel}
          >
            <span className={item.visible ? "text-sidebar-active" : "text-fg-muted"}>
              {item.renderIcon(MENU_ICON_SIZE)}
            </span>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.visible && (
              <Check size={LAYOUT_MENU_CHECK_ICON_SIZE} className="shrink-0 text-sidebar-active" />
            )}
          </button>
        ))}
        <div className={MENU_DIVIDER} />
        <ChatLayoutMenuSection />
        <div className={MENU_DIVIDER} />
        <div className={MENU_SECTION}>{t("layoutPreset.official")}</div>
        {OFFICIAL_WORKSPACE_LAYOUT_IDS.map((id) => {
          const Icon = OFFICIAL_LAYOUT_PRESET_ICON[id];
          return (
            <button
              key={id}
              type="button"
              role="menuitem"
              className={MENU_ROW}
              onClick={() => applyOfficial(id)}
            >
              <Icon size={MENU_ICON_SIZE} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {t(OFFICIAL_LAYOUT_PRESET_LABEL_KEY[id])}
              </span>
            </button>
          );
        })}
        <div className={MENU_DIVIDER} />
        <div className={MENU_SECTION}>{t("layoutPreset.customSection")}</div>
        {profiles.length === 0 ? (
          <div className="px-2 py-2 text-caption text-fg-muted">
            {t("layoutPreset.customEmpty")}
          </div>
        ) : (
          profiles.map((profile) => (
            <div
              key={profile.id}
              className="flex h-8 items-center gap-1 rounded-md pr-1 hover:bg-surface-hover"
            >
              <button
                type="button"
                role="menuitem"
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-body"
                onClick={() => applyCustom(profile)}
                title={profile.name}
              >
                <Save size={MENU_ICON_SIZE} className="shrink-0" />
                <span className="min-w-0 truncate">{profile.name}</span>
              </button>
              <button
                type="button"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-active hover:text-danger"
                title={t("layoutPreset.delete")}
                aria-label={t("layoutPreset.delete")}
                onClick={(event) => {
                  event.stopPropagation();
                  deleteCustomLayoutProfile(profile.id);
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))
        )}
        <div className={MENU_DIVIDER} />
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={layoutEditing}
          className={MENU_ROW}
          onClick={() => {
            setOpen(false);
            toggleLayoutEdit();
          }}
        >
          <LayoutTemplate
            size={MENU_ICON_SIZE}
            className={`shrink-0 ${layoutEditing ? "text-sidebar-active" : ""}`}
          />
          <span className="min-w-0 flex-1 truncate">{editLabel}</span>
        </button>
        <button type="button" role="menuitem" className={MENU_ROW} onClick={beginSave}>
          <Save size={MENU_ICON_SIZE} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("layoutPreset.save")}</span>
        </button>
      </DropdownShell>
      {naming && (
        <NamePromptModal
          title={t("layoutPreset.saveTitle")}
          placeholder={t("layoutPreset.savePlaceholder")}
          initial={defaultSaveName}
          onConfirm={confirmSave}
          onCancel={() => setNaming(false)}
        />
      )}
    </div>
  );
}
