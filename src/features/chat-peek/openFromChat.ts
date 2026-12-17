/**
 * 对话内容的统一打开入口：点文件 / 网址时决定去编辑器标签还是临时预览窗。
 *
 * - 编辑器栏正显示：照旧开成编辑器标签（用户已经在用编辑器，不再叠一层预览）。
 * - 编辑器栏隐藏：在对话窗旁边弹出临时预览窗，不打扰当前布局。
 * - Ctrl / ⌘ + 点击：文件直接开成编辑器标签并亮起编辑器栏；网址交给系统浏览器。
 * - 插件包（`.seplugin`）：不进编辑器，交给安装审阅框（与系统双击同一条路）。
 * - 主题包（`.sdt`）：不进编辑器，交给主题导入审阅框。
 */
import type { MouseEvent as ReactMouseEvent } from "react";
import { openExternal } from "../../platform/shell";
import { useEditorStore } from "../../stores/editorStore";
import { useFileRevealStore } from "../../stores/fileRevealStore";
import { resolveWorkspacePath } from "../../stores/workspacePath";
import { readChatPaneVisibility } from "../chat-workspace/chatPaneVisibility";
import { openPluginPackageForInstall } from "../plugin-file-open/openPluginPackage";
import { isPluginPackagePath } from "../plugin-file-open/pluginPackagePath";
import { openThemePackageForImport } from "../theme/import/openThemePackage";
import { isThemePackagePath } from "../../platform/themePackageDrop";
import {
  openFilePeek,
  openWebPeek,
  resolveFileRange,
  showEditorPane,
  type ChatPeekRange,
} from "./chatPeekStore";

const WEB_URL_RE = /^https?:\/\//i;

/** 是否为可在内置浏览器打开的 http(s) 网址。 */
export function isWebUrl(href: string): boolean {
  return WEB_URL_RE.test(href);
}

/** 点击是否带「直接打开」修饰键（Ctrl / ⌘）。 */
export function wantsDirectOpen(event?: Pick<ReactMouseEvent, "ctrlKey" | "metaKey">): boolean {
  return !!event && (event.ctrlKey || event.metaKey);
}

export async function openChatFile(
  requestedPath: string,
  options: { range?: ChatPeekRange; direct?: boolean } = {},
): Promise<void> {
  const path = resolveWorkspacePath(requestedPath);
  if (isPluginPackagePath(path)) {
    openPluginPackageForInstall(path);
    return;
  }
  if (isThemePackagePath(path)) {
    openThemePackageForImport(path);
    return;
  }
  useFileRevealStore.getState().reveal(path);
  if (!options.direct && !readChatPaneVisibility().editor) {
    await openFilePeek(path, options.range);
    return;
  }
  if (options.direct) showEditorPane();
  await useEditorStore.getState().openFile(path);
  if (!options.range) return;
  const resolved = resolveFileRange(path, options.range);
  if (resolved) useEditorStore.getState().revealRange(path, resolved.start, resolved.end);
}

/** Markdown 网址：http(s) 走内置浏览器（标签或预览窗），其他协议与修饰键点击交给系统。 */
export async function openChatUrl(href: string, options: { direct?: boolean } = {}): Promise<void> {
  if (options.direct || !WEB_URL_RE.test(href)) {
    await openExternal(href);
    return;
  }
  if (readChatPaneVisibility().editor) {
    useEditorStore.getState().openBrowserTab({ url: href });
    return;
  }
  openWebPeek(href);
}

/** 网址菜单「内置浏览器」：直接开成编辑器里的网页标签并亮起编辑器栏。 */
export function openChatUrlInEditor(href: string): void {
  showEditorPane();
  useEditorStore.getState().openBrowserTab({ url: href });
}
