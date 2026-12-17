import { Code2, LayoutDashboard, MessageSquare, type LucideIcon } from "../../shared/ui/icons";
import type { OfficialWorkspaceLayoutId } from "../../stores/workspaceLayoutPresets";

/** 官方预设在顶栏下拉与布局编辑页里共用的图标。 */
export const OFFICIAL_LAYOUT_PRESET_ICON: Record<OfficialWorkspaceLayoutId, LucideIcon> = {
  chat: MessageSquare,
  office: LayoutDashboard,
  code: Code2,
};

/** 官方预设名称的 i18n key（`workspace` 命名空间）。 */
export const OFFICIAL_LAYOUT_PRESET_LABEL_KEY: Record<OfficialWorkspaceLayoutId, string> = {
  chat: "layoutPreset.chat",
  office: "layoutPreset.office",
  code: "layoutPreset.code",
};
