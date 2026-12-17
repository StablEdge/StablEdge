/**
 * 文件树右键菜单里跨模块的动作：在终端打开、添加到对话、在文件夹中查找。
 * 文件系统本身的增删改仍在 `fileActions.ts`。
 */
import type { TerminalShellKind } from "../../../generated/commands";
import { PREF_KEY_TERMINAL_PANEL_HIDDEN } from "../layoutPrefs";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { useTerminalStore } from "../../../stores/terminalStore";
import { useChatStore } from "../../../stores/chatStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { deliverPathsToChat } from "../../../platform/localFileDrag";
import { useFileSearchStore } from "../../../features/file-search";
import { defaultTerminalShell } from "../../../shared/prefs/terminalPrefs";
import { relativePath } from "./fileActions";

/** 进入目录的命令。SSH 终端是远端 POSIX shell；本机按默认终端 shell 选写法。 */
export function changeDirectoryCommand(dir: string, shell: TerminalShellKind | "remote"): string {
  if (shell === "cmd") return `cd /d "${dir}"`;
  return `cd '${dir.replace(/'/g, shell === "power_shell" ? "''" : "'\\''")}'`;
}

/** 新开一个终端并进入 `dir`；终端栏被隐藏时一并显示出来。 */
export async function openTerminalAt(args: {
  dir: string;
  rootPath: string;
  remote: boolean;
  memberWorkspaceUuid?: string;
}): Promise<void> {
  const prefs = useUiPreferences.getState();
  prefs.set(PREF_KEY_TERMINAL_PANEL_HIDDEN, "0");
  // 终端本来就从项目根启动，根目录不必再 cd。
  const atRoot = args.dir.replace(/[\\/]+$/, "") === args.rootPath.replace(/[\\/]+$/, "");
  const command = atRoot
    ? undefined
    : changeDirectoryCommand(args.dir, args.remote ? "remote" : defaultTerminalShell(prefs.values));
  await useTerminalStore
    .getState()
    .createUserTerminal(command, undefined, args.memberWorkspaceUuid);
}

/**
 * 新建一条对话后以附件交给它的输入框。对话切换后输入框要过一两帧才换到新对话，
 * 先等两帧再投递；还没有注册 drop 目标时按帧重试。
 */
export function addPathsToNewChat(paths: string[]): void {
  const workspaceUuid = useWorkspaceStore.getState().state?.active_workspace?.uuid ?? null;
  useChatStore.getState().createThread(workspaceUuid);
  let attempts = 0;
  const tryDeliver = () => {
    attempts += 1;
    if (attempts > 2 && deliverPathsToChat(paths)) return;
    if (attempts < 30) requestAnimationFrame(tryDeliver);
  };
  requestAnimationFrame(tryDeliver);
}

/** 打开文件搜索并把范围限定到 `dir`（相对工作区根的 glob）。 */
export function findInFolder(args: {
  dir: string;
  rootPath: string;
  workspaceUuid: string | null;
}): void {
  const root = args.rootPath.replace(/[\\/]+$/, "");
  const dir = args.dir.replace(/[\\/]+$/, "");
  const rel = dir === root ? "" : relativePath(root, dir).replace(/\\/g, "/");
  const search = useFileSearchStore.getState();
  search.patch(args.workspaceUuid, {
    include: rel ? `${rel}/**` : "",
    filtersExpanded: Boolean(rel) || search.getSlice(args.workspaceUuid).filtersExpanded,
  });
  search.openView(args.workspaceUuid);
}
