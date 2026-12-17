import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { useEditorStore } from "../../stores/editorStore";
import { absolutePathToFileUrl, isBrowserTab } from "../../stores/editorTabs";
import { sameTabUrl } from "../../stores/browserUrl";
import {
  recordLocalPreviewBaseline,
  reloadLocalPreviewIfChanged,
} from "../../stores/localPreviewReload";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { WORKSPACE_DROP_EDGE } from "../../stores/workspaceLayoutTree";
import { findRightEditorPaneId } from "../../features/editor/preview-split/rightEditorPane";
import { BROWSER_SITE_POLICY } from "./constants";

function findPreviewTabId(url: string): string | null {
  const tab = useEditorStore
    .getState()
    .tabs.find((candidate) => isBrowserTab(candidate) && sameTabUrl(candidate.url, url));
  return tab?.id ?? null;
}

/**
 * HTML 在内置浏览器标签里打开（可跑脚本、可调试）。
 *
 * 已有同一页面的标签时只激活它；页面或它引用的资源自上次看过之后变了就重载，
 * 否则用户看到的还是旧内容。新开的标签记下当前修改时间作为基线。
 *
 * @returns 承载预览的浏览器标签 id；没能打开时为 null。
 */
export function previewHtmlInBrowserTab(path: string, name: string): string | null {
  const url = absolutePathToFileUrl(path);
  const existingId = findPreviewTabId(url);
  useEditorStore.getState().openBrowserTab({
    url,
    title: name,
    policy: BROWSER_SITE_POLICY.LOCAL_PREVIEW,
  });
  if (existingId) {
    void reloadLocalPreviewIfChanged(existingId);
    return existingId;
  }
  const createdId = findPreviewTabId(url);
  if (createdId) void recordLocalPreviewBaseline(createdId, path);
  return createdId;
}

/** 把浏览器标签摆到 `paneId` 右边的分屏组：已有就挪过去，没有就新拆一个。 */
function placeTabRightOf(tabId: string, paneId: string): void {
  const editor = useEditorStore.getState();
  const rightPaneId = findRightEditorPaneId(useWorkspaceLayoutStore.getState().root, paneId);
  if (!rightPaneId) {
    // 分屏组已到上限时这里会退化成「在原分屏组里打开」，不报错。
    editor.splitPaneWithTab(tabId, paneId, WORKSPACE_DROP_EDGE.RIGHT);
    return;
  }
  if (editor.tabPaneId[tabId] === rightPaneId) {
    editor.selectTabInPane(rightPaneId, tabId);
    return;
  }
  editor.moveTabToPane(tabId, rightPaneId);
}

/**
 * HTML 在右侧分屏的内置浏览器标签里预览：页面需要跑脚本、要开发者工具时用，保存后才刷新。
 *
 * 打开 / 去重 / 重载与 {@link previewHtmlInBrowserTab} 完全一致；随后把浏览器标签摆进
 * `paneId` 右边的分屏组，代码标签留在原分屏组，焦点也还给它。
 *
 * @returns 承载预览的浏览器标签 id；没能打开时为 null。
 */
export function previewHtmlToSide(path: string, name: string, paneId: string): string | null {
  const codeTabId =
    useEditorStore.getState().panes.find((pane) => pane.id === paneId)?.activeTabId ?? null;
  const browserTabId = previewHtmlInBrowserTab(path, name);
  if (!browserTabId) return null;
  placeTabRightOf(browserTabId, paneId);
  const editor = useEditorStore.getState();
  // 退化到同一分屏组时不抢回焦点：否则浏览器标签被代码标签盖住，看起来像什么都没发生。
  const movedAway = editor.tabPaneId[browserTabId] !== paneId;
  if (movedAway && codeTabId && codeTabId !== browserTabId) {
    editor.selectTabInPane(paneId, codeTabId);
  }
  return browserTabId;
}

/** HTML 用系统默认浏览器打开。 */
export function openHtmlInSystemBrowser(path: string): void {
  void invokeCmd(CMD.FS_OPEN_IN_BROWSER, { path }).catch(() => undefined);
}
