/**
 * 侧栏分组的可选图标与颜色。
 *
 * 图标用 antd 的 **Filled（实体）** 系列，而不是描边图标：分组是「分类标识」，
 * 实心在侧栏里更容易和小字号文字区分。颜色只用语义 token，避免裸色值或 `dark:` 配对。
 */
import type { ComponentType } from "react";
import {
  AppstoreFilled,
  BookFilled,
  BugFilled,
  CodeFilled,
  CompassFilled,
  ContactsFilled,
  DatabaseFilled,
  ExperimentFilled,
  FileTextFilled,
  FolderFilled,
  FormatPainterFilled,
  HddFilled,
  ProjectFilled,
  RocketFilled,
  SafetyCertificateFilled,
  StarFilled,
  ThunderboltFilled,
  ToolFilled,
} from "@ant-design/icons";

export interface SidebarFolderIconProps {
  size?: number;
  className?: string;
}

export type SidebarFolderIconComponent = ComponentType<SidebarFolderIconProps>;

/** antd 图标没有 `size`，统一用字号控制，调用方不必关心实现。 */
function solidIcon(Icon: typeof FolderFilled): SidebarFolderIconComponent {
  function SolidIcon({ size = 14, className }: SidebarFolderIconProps) {
    return <Icon className={className} style={{ fontSize: size }} />;
  }
  return SolidIcon;
}

export const SIDEBAR_FOLDER_ICONS = {
  folder: solidIcon(FolderFilled),
  briefcase: solidIcon(ProjectFilled),
  bug: solidIcon(BugFilled),
  rocket: solidIcon(RocketFilled),
  flask: solidIcon(ExperimentFilled),
  book: solidIcon(BookFilled),
  terminal: solidIcon(CodeFilled),
  database: solidIcon(DatabaseFilled),
  server: solidIcon(HddFilled),
  users: solidIcon(ContactsFilled),
  palette: solidIcon(FormatPainterFilled),
  zap: solidIcon(ThunderboltFilled),
  star: solidIcon(StarFilled),
  code: solidIcon(FileTextFilled),
  globe: solidIcon(CompassFilled),
  shield: solidIcon(SafetyCertificateFilled),
  layers: solidIcon(AppstoreFilled),
  wrench: solidIcon(ToolFilled),
} as const;

export type SidebarFolderIconKey = keyof typeof SIDEBAR_FOLDER_ICONS;

export const DEFAULT_SIDEBAR_FOLDER_ICON: SidebarFolderIconKey = "folder";

export const SIDEBAR_FOLDER_COLORS = {
  neutral: "text-fg-muted",
  brand: "text-brand",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
} as const;

export type SidebarFolderColorKey = keyof typeof SIDEBAR_FOLDER_COLORS;

export const DEFAULT_SIDEBAR_FOLDER_COLOR: SidebarFolderColorKey = "neutral";

/** 存储里的旧数据可能只有 id/name，读到不认识的 key 一律退回默认值。 */
export function folderIcon(key: string | undefined): SidebarFolderIconComponent {
  return key && key in SIDEBAR_FOLDER_ICONS
    ? SIDEBAR_FOLDER_ICONS[key as SidebarFolderIconKey]
    : SIDEBAR_FOLDER_ICONS[DEFAULT_SIDEBAR_FOLDER_ICON];
}

export function folderColorClass(key: string | undefined): string {
  return key && key in SIDEBAR_FOLDER_COLORS
    ? SIDEBAR_FOLDER_COLORS[key as SidebarFolderColorKey]
    : SIDEBAR_FOLDER_COLORS[DEFAULT_SIDEBAR_FOLDER_COLOR];
}

export function isFolderIconKey(value: unknown): value is SidebarFolderIconKey {
  return typeof value === "string" && value in SIDEBAR_FOLDER_ICONS;
}

export function isFolderColorKey(value: unknown): value is SidebarFolderColorKey {
  return typeof value === "string" && value in SIDEBAR_FOLDER_COLORS;
}
