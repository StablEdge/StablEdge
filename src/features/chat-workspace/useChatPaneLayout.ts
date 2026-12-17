import { useEffect, useMemo } from "react";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { ensureMainWindowMinSize } from "../../platform/windowSize";
import { chatWorkspaceMinSize, visibleLeafFilter, type PaneVisibility } from "./chatPaneLayout";
import { resolveChatPaneVisibility, useChatPaneHiddenFlags } from "./chatPaneVisibility";
import { projectVisibleLayout, type WorkspaceRenderNode } from "../../stores/workspaceLayoutTree";
import { useThemeSidebarWidth } from "../theme/store/useThemeLayoutMetrics";

export interface ChatPaneLayout {
  /** 含隐藏叶子的完整渲染树：显隐只改 CSS，保证幸存工作区不因拓扑变化卸载重挂。 */
  root: WorkspaceRenderNode | null;
  /**
   * 只含可见叶子的投影树；全部隐藏时为 null（实际不会发生，对话区会被强制显示）。
   * 布局编辑覆盖层必须用它，否则会给隐藏的工作区也盖上磁贴，且按完整树的比例切分，与真实分块错位。
   */
  visibleRoot: WorkspaceRenderNode | null;
  /** 三类工作区的隐藏态。 */
  hiddenPanes: PaneVisibility;
  filePanelHidden: boolean;
  conversationHidden: boolean;
  editorPanelHidden: boolean;
  terminalPanelHidden: boolean;
  /**
   * 展开侧栏还能停靠在布局流里的整窗最小宽度；窄于它侧栏必须自动收起，
   * 完整内容改由图标栏悬停临时唤起，否则三栏会被挤到各自最小宽度以下。
   */
  expandedSidebarDockMinWidth: number;
}

/**
 * 对话工作区布局的读取侧适配。
 *
 * 排布本身住在 `workspaceLayoutStore`（编辑器的分屏动作、插件叶子的挂摘也都改那棵
 * 树），这里只做三件事：把可见性叠上去投影出渲染树、据此把主窗口最小尺寸落到系统上，
 * 以及在偏好回读完成后触发一次装载。
 *
 * 尺寸用比例而非像素，因此不需要 ResizeObserver：容器变化由 flex 自行分配，拖拽时的
 * 像素换算在渲染层就地完成（那里才有分支容器的 rect）。
 */
export function useChatPaneLayout(params: {
  isChatActive: boolean;
  windowMaximized: boolean;
}): ChatPaneLayout {
  const { isChatActive, windowMaximized } = params;

  const hidden = useChatPaneHiddenFlags();
  const storedRoot = useWorkspaceLayoutStore((s) => s.root);
  const sidebarWidth = useThemeSidebarWidth();

  // 与 Ctrl+F 调度共用同一可见性判定，避免快捷键把状态写进未挂载的面板。
  const visibility = resolveChatPaneVisibility(hidden);
  const filePanelHidden = !visibility.file;
  const conversationHidden = !visibility.conversation;
  const editorPanelHidden = !visibility.editor;
  const terminalPanelHidden = !visibility.terminal;

  const hiddenPanes = useMemo<PaneVisibility>(
    () => ({
      file: filePanelHidden,
      conversation: conversationHidden,
      editor: editorPanelHidden,
      terminal: terminalPanelHidden,
    }),
    [filePanelHidden, conversationHidden, editorPanelHidden, terminalPanelHidden],
  );

  // 渲染层始终使用完整树：显隐只改变节点的 CSS 与空间分配，不能剪掉叶子。否则幸存
  // 工作区会因 React 父级拓扑变化而卸载重挂，表现为 Monaco / 对话 / 终端刷新。
  const root = useMemo(() => projectVisibleLayout(storedRoot, () => true), [storedRoot]);
  const visibleRoot = useMemo(
    () => projectVisibleLayout(storedRoot, visibleLeafFilter(hiddenPanes)),
    [storedRoot, hiddenPanes],
  );

  // 系统最小尺寸按「侧栏已降级到图标栏」算，而不是它此刻的展开状态：那是布局还能守住
  // 三栏最小宽度的真实地板。按展开态下发会把窗口锁在更大的尺寸上，用户既拖不小、也永远
  // 走不到侧栏自动收起、改用悬浮抽屉的那段宽度；两者衔接是严丝合缝的——窄于
  // expandedSidebarDockMinWidth 时侧栏正好让出展开宽度（默认 280px，主题可改）。
  const required = useMemo(() => chatWorkspaceMinSize(false, visibleRoot), [visibleRoot]);
  const expandedSidebarDockMinWidth = useMemo(
    () => chatWorkspaceMinSize(true, visibleRoot, sidebarWidth).width,
    [visibleRoot, sidebarWidth],
  );

  // 依赖写成两个数而不是 `required` 对象：拖分隔条时布局树每帧换新对象，但最小尺寸只跟
  // 结构有关、跟比例无关，按对象身份挂依赖会让这个装满 IPC 往返的副作用按帧重放。
  const { width: requiredWidth, height: requiredHeight } = required;
  useEffect(() => {
    if (windowMaximized) return;
    if (!isChatActive) {
      void ensureMainWindowMinSize();
      return;
    }
    void ensureMainWindowMinSize(requiredWidth, requiredHeight);
  }, [isChatActive, requiredWidth, requiredHeight, windowMaximized]);

  return {
    root,
    visibleRoot,
    hiddenPanes,
    filePanelHidden,
    conversationHidden,
    editorPanelHidden,
    terminalPanelHidden,
    expandedSidebarDockMinWidth,
  };
}
