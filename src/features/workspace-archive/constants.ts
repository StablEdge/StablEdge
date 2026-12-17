/**
 * 项目 / 对话归档（0.4.7，设计稿 project-ui §3.1）的前端常量。
 * 命令与错误码由数据层（A）登记在 platform/commands.ts、platform/errorCodes.ts。
 */
import type { SettingsTab } from "../settings/navigation";

/**
 * 设置页「项目」分组的两个二级页，id 由设置页（D）登记在 features/settings/navigationProjectsPages.ts。
 * - 项目列表：侧栏「已归档 N 个项目 ›」、归档项目提示里的「在设置中查看」。
 * - 已归档对话：归档对话提示里的「在设置中查看」。
 */
export const ARCHIVE_PROJECTS_SETTINGS_TAB: SettingsTab = "projects.list";
export const ARCHIVE_THREADS_SETTINGS_TAB: SettingsTab = "projects.archivedThreads";

/** 归档 / 恢复提示的停留时长，与 fork 释放提示一致。 */
export const ARCHIVE_TOAST_MS = 5000;

/** 暂留的已归档当前项目：整块变淡，切走后隐藏。 */
export const ARCHIVE_KEPT_DRAWER_CLASS = "opacity-[.62]";

/** 侧栏底部「已归档 N 个项目 ›」入口。 */
export const ARCHIVED_ENTRY_CLASS =
  "flex w-full items-center gap-3 rounded-lg py-1.5 pl-3 pr-2 text-caption text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg-secondary";

/** 全局搜索结果上的「已归档」小标签（与设置页同款：danger-soft 底 + danger 字）。 */
export const ARCHIVED_TAG_CLASS =
  "shrink-0 rounded-[3px] bg-danger-soft px-1 text-micro leading-4 text-danger";
