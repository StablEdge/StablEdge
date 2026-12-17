/**
 * 工具入参里的目标路径 → 可直接喂给编辑器 / 文件树的绝对路径。
 *
 * agent 的 `path` 既可能是绝对路径也可能是工作区相对路径，分隔符还可能与宿主
 * 不一致。这里统一按当前工作区根解析并归一分隔符，使结果与文件树节点路径逐
 * 字符一致（Windows 后端返回 `\`）——那是文件树高亮 / 展开匹配的前提。
 */
import { useWorkspaceStore } from "./workspaceStore";

/** 是否为绝对路径（Windows 盘符 / UNC / POSIX 根）。 */
export function isAbsolutePath(path: string): boolean {
  return /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(path);
}

/** 把 Win32 canonicalize 的内部路径还原成可供前端及 Explorer 使用的普通路径。 */
export function stripWindowsVerbatimPrefix(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/i, "");
}

type WorkspaceState = ReturnType<typeof useWorkspaceStore.getState>["state"];

/** 工作区根（无活动工作区时退回项目主目录）；都没有时为 null。也用作 store selector。 */
export function workspaceRootOf(ws: WorkspaceState): string | null {
  return ws?.active_workspace?.path ?? ws?.projects_home ?? null;
}

/** 当前工作区根（非 React 场景）。 */
export function currentWorkspaceRoot(): string | null {
  return workspaceRootOf(useWorkspaceStore.getState().state);
}

/**
 * 按当前工作区根把 `path` 解析为绝对路径并归一分隔符。
 * 已是绝对路径时只归一分隔符；无工作区根时原样返回。
 */
export function resolveWorkspacePath(path: string): string {
  const root = currentWorkspaceRoot();
  const externalPath = stripWindowsVerbatimPrefix(path);
  if (isAbsolutePath(externalPath)) {
    return root && root.includes("\\") ? externalPath.replace(/\//g, "\\") : externalPath;
  }
  if (!root) return externalPath;
  const sep = root.includes("\\") ? "\\" : "/";
  const rel = externalPath.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep);
  return `${root.replace(/[\\/]+$/, "")}${sep}${rel}`;
}
