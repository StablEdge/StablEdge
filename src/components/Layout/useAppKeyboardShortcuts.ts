import { useEffect } from "react";
import { handleWorkspaceFindShortcut } from "../../features/workspace-search";
import { useNewFileDialogStore } from "../../stores/newFileDialogStore";
import { isDisabledReloadShortcut } from "./keyboardGuards";
import { useAppZoomShortcuts } from "./useAppZoomShortcuts";

const NEW_FILE_KEY = "n";

/** 在捕获阶段挂一个 keydown 监听，卸载时摘掉。 */
function useCaptureKeydown(handler: (event: KeyboardEvent) => void): void {
  useEffect(() => {
    window.addEventListener("keydown", handler, { capture: true });
    return () => window.removeEventListener("keydown", handler, { capture: true });
  }, [handler]);
}

function preventReloadShortcut(event: KeyboardEvent): void {
  if (!isDisabledReloadShortcut(event)) return;
  event.preventDefault();
  event.stopPropagation();
}

function openWorkspaceFind(event: KeyboardEvent): void {
  handleWorkspaceFindShortcut(event);
}

function openNewFileOnShortcut(event: KeyboardEvent): void {
  const pressed = event.ctrlKey || event.metaKey;
  if (!pressed || !event.shiftKey || event.key.toLowerCase() !== NEW_FILE_KEY) return;
  event.preventDefault();
  event.stopPropagation();
  useNewFileDialogStore.getState().openDialog();
}

/**
 * 主窗口的全局快捷键：屏蔽 WebView 刷新、工作区查找、Ctrl/⌘+Shift+N 新建文件。
 * 一律走捕获阶段，抢在编辑器 / 输入框之前处理。
 * 界面缩放（Ctrl+滚轮 / Ctrl+= / - / 0）例外：走冒泡阶段，让自带缩放的组件先处理。
 */
export function useAppKeyboardShortcuts(): void {
  useCaptureKeydown(preventReloadShortcut);
  useCaptureKeydown(openWorkspaceFind);
  useCaptureKeydown(openNewFileOnShortcut);
  useAppZoomShortcuts();
}
