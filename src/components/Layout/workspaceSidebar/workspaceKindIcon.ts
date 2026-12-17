import {
  Cloudy,
  Folder,
  FolderOpen,
  Layers,
  MessagesSquare,
  type LucideIcon,
} from "../../../shared/ui/icons";
import { WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_SSH } from "./constants";

/** 工作区类型图标；侧栏抽屉、输入框项目选择器、「文件 › 新建窗口」共用，保证同一类型处处同一个图标。 */
export const WORKSPACE_KIND_ICONS = {
  none: MessagesSquare,
  local: Folder,
  localOpen: FolderOpen,
  ssh: Cloudy,
  composite: Layers,
} as const satisfies Record<string, LucideIcon>;

/** `kind` 为空表示不属于任何项目（默认对话）。 */
export function workspaceKindIcon(
  kind: string | null | undefined,
  { open = false }: { open?: boolean } = {},
): LucideIcon {
  if (!kind) return WORKSPACE_KIND_ICONS.none;
  if (kind === WORKSPACE_KIND_SSH) return WORKSPACE_KIND_ICONS.ssh;
  if (kind === WORKSPACE_KIND_COMPOSITE) return WORKSPACE_KIND_ICONS.composite;
  return open ? WORKSPACE_KIND_ICONS.localOpen : WORKSPACE_KIND_ICONS.local;
}
