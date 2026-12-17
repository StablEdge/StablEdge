import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChatView } from "../../components/Chat/ChatView";
import { ProjectFilePanel } from "./project-files";
import { EditorPaneSlot, EditorWorkspaceEffects } from "../../components/editor/EditorPaneSlot";
import { PaneSplitter } from "../../shared/ui/PaneSplitter";
import {
  CHAT_PANE_ID_CONVERSATION,
  CHAT_PANE_ID_EDITOR,
  CHAT_PANE_ID_FILE,
  CHAT_PANE_ID_TERMINAL,
  CHAT_WORKSPACE_PANE_FRAME_CLASS,
  type ChatPaneId,
} from "./constants";
import { chatPaneMinSize, visibleLeafFilter } from "./chatPaneLayout";
import { usePaneCloseSlide, type LeafVisibility } from "./usePaneCloseSlide";
import { PANE_LEAF_ATTR, usePaneCloseSlideStore } from "../../stores/paneCloseSlideStore";
import { useSplitDrag, useSplitDragPreviewRatio } from "./useSplitDrag";
import {
  WORKSPACE_PANE_KIND,
  WORKSPACE_SPLIT_DIRECTION,
  editorPaneIdOf,
  leafKindOf,
  type WorkspaceLeafId,
  type WorkspaceRenderBranch,
  type WorkspaceRenderNode,
} from "../../stores/workspaceLayoutTree";
import { clampRatioToMinSizes, measureMinSize } from "../../stores/workspaceLayoutMetrics";
import { LayoutEditorPage } from "./layout-editor/LayoutEditorPage";
import type { ChatPaneLayout } from "./useChatPaneLayout";
import {
  WORKSPACE_PANE_FILL_CLASS,
  WORKSPACE_PANE_FRAME_CLASS,
} from "../../shared/ui/workspacePaneStyles";
import { PluginWorkspaceLayoutSlot } from "../plugin-workspace/PluginWorkspaceMountLayer";
import { useChatPaneFocusStore } from "../workspace-search/chatPaneFocusStore";
import { WORKSPACE_SEARCH_ATTR } from "../workspace-search/constants";
import { TerminalWorkspacePane } from "../terminal-workspace/TerminalWorkspacePane";
import { ChatPeekLayer } from "../chat-peek/ChatPeekLayer";
import { useChatPeekStore } from "../chat-peek/chatPeekStore";

/** 每个槽位共用的填充样式：撑满父 flex 分配的空间，并允许被压缩到内容以下。 */
const PANE_SLOT_CLASS = "flex min-h-0 min-w-0 overflow-hidden";
/** 槽位里常驻的一层：平时铺满，关闭滑出时固定成原尺寸让内容整体移出。 */
const PANE_SLOT_INNER_CLASS = "flex min-h-0 min-w-0 flex-1";

/**
 * 焦点登记外壳：包住整个槽位，事件按 DOM 树冒泡到这里，用于 Ctrl+F 等按「当前所在
 * 工作区」分派的快捷键。编辑器有多个分屏时它们共用 `editor` 这一个身份。
 */
function PaneFocusScope({
  paneId,
  leafId,
  children,
}: {
  paneId: ChatPaneId;
  leafId: WorkspaceLeafId;
  children: ReactNode;
}) {
  const setActive = () => useChatPaneFocusStore.getState().setActiveChatPane(paneId);
  return (
    <div
      className={`${PANE_SLOT_CLASS} flex-1`}
      {...{ [WORKSPACE_SEARCH_ATTR]: paneId, [PANE_LEAF_ATTR]: leafId }}
      onMouseDownCapture={setActive}
      onFocusCapture={setActive}
    >
      {children}
    </div>
  );
}

/** 预览窗借走的标签不在（隐藏着的）编辑器分屏里重复渲染。 */
function PeekAwareEditorPaneSlot({ paneId }: { paneId: string }) {
  const borrowedTabId = useChatPeekStore((s) => s.target?.tabId ?? null);
  return <EditorPaneSlot paneId={paneId} borrowedTabId={borrowedTabId} />;
}

/** 单个叶子的内容：文件树 / 对话区 / 某一个编辑器分屏组 / 插件工作区。 */
function LeafSlot({ leafId }: { leafId: WorkspaceLeafId }) {
  const kind = leafKindOf(leafId);

  if (kind === CHAT_PANE_ID_FILE) {
    return (
      <PaneFocusScope paneId={CHAT_PANE_ID_FILE} leafId={leafId}>
        <ProjectFilePanel />
      </PaneFocusScope>
    );
  }

  if (kind === CHAT_PANE_ID_EDITOR) {
    const paneId = editorPaneIdOf(leafId);
    if (!paneId) return null;
    return (
      <PaneFocusScope paneId={CHAT_PANE_ID_EDITOR} leafId={leafId}>
        <PeekAwareEditorPaneSlot paneId={paneId} />
      </PaneFocusScope>
    );
  }

  if (kind === CHAT_PANE_ID_TERMINAL) {
    return (
      <PaneFocusScope paneId={CHAT_PANE_ID_TERMINAL} leafId={leafId}>
        <TerminalWorkspacePane />
      </PaneFocusScope>
    );
  }

  // 插件不登记焦点身份：iframe 由 MountLayer 稳定挂载，这里只留占位槽。
  if (kind === WORKSPACE_PANE_KIND.PLUGIN) {
    return (
      <div className={`${PANE_SLOT_CLASS} flex-1`} {...{ [PANE_LEAF_ATTR]: leafId }}>
        <PluginWorkspaceLayoutSlot leafId={leafId} />
      </div>
    );
  }

  return (
    <PaneFocusScope paneId={CHAT_PANE_ID_CONVERSATION} leafId={leafId}>
      <div data-conversation-pane className={`${PANE_SLOT_CLASS} flex-1`}>
        <main
          data-workspace-pane-kind="conversation"
          className={`${WORKSPACE_PANE_FILL_CLASS} ${WORKSPACE_PANE_FRAME_CLASS}`}
        >
          <ChatView />
        </main>
      </div>
    </PaneFocusScope>
  );
}

/**
 * 一个分割分支：按 `ratio` 给两个子树分配空间，中间放可拖拽的分隔条。
 *
 * 拖拽时把光标位置换算成比例，并按两侧子树的最小宽高夹取，任一侧都不会被拖没；
 * 结果写回布局树中该分支的 `path`，并连带补偿同方向的嵌套分支，只让紧挨分隔条的两块
 * 变化（见 {@link useSplitDrag}）。方向为 `row` 时沿 X 轴、`column` 时沿 Y 轴。
 *
 * 拖拽过程中的比例只落在本组件的局部状态里，松手才提交给 store。写 store 的代价不在
 * store 本身，而在它的下游：布局树换新对象会让 `AppLayout` 连同三栏内容整棵重渲，并且
 * 每次都要把布局序列化进 UI 偏好——按帧做这两件事，拖一条分隔条能把整个界面拖卡。局部
 * 状态配合 {@link LayoutNodeView} 的 memo，拖拽期间只有这一个分支重渲，两侧内容原样复用。
 *
 * 某一侧关闭时不立刻藏起，而是滑出；重新显示时从所在一侧滑入（见 {@link usePaneCloseSlide}）。
 */
function LayoutBranchView({
  node,
  isVisible,
}: {
  node: WorkspaceRenderBranch;
  isVisible: LeafVisibility;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const firstSlotRef = useRef<HTMLDivElement>(null);
  const secondSlotRef = useRef<HTMLDivElement>(null);
  const slotRefs = useMemo(() => [firstSlotRef, secondSlotRef] as const, []);
  const [constrainedRatio, setConstrainedRatio] = useState(node.ratio);
  const isRow = node.direction === WORKSPACE_SPLIT_DIRECTION.ROW;
  const firstVisible = nodeHasVisibleLeaf(node.children[0], isVisible);
  const secondVisible = nodeHasVisibleLeaf(node.children[1], isVisible);
  const slide = usePaneCloseSlide({ isRow, firstVisible, secondVisible, isVisible, slotRefs });
  // 正在滑动的一侧始终保持显示：滑入途中被关上的那一次提交里它还没转成滑出，先 `hidden`
  // 会打断过渡，回收就变成了直接消失。
  const firstShown = firstVisible || slide.closingSide === 0 || slide.openingSide === 0;
  const secondShown = secondVisible || slide.closingSide === 1 || slide.openingSide === 1;
  // 第二侧滑入时第一侧先铺满剩余空间，跟着它的展开逐步让位。
  const firstFills = !secondVisible || slide.openingSide === 1;
  const visibleMinSize = (leafId: WorkspaceLeafId) =>
    isVisible(leafId) ? chatPaneMinSize(leafId) : { width: 0, height: 0 };
  const firstMin = measureMinSize(node.children[0], visibleMinSize);
  const secondMin = measureMinSize(node.children[1], visibleMinSize);
  const firstMinPx = isRow ? firstMin.width : firstMin.height;
  const secondMinPx = isRow ? secondMin.width : secondMin.height;

  // 布局树存比例，但窗口缩放、显隐/新增其它工作区时父容器会在没有拖动手柄的情况下
  // 改变尺寸。每个分支都要据新尺寸重新夹取显示比例，否则对话区会暂时小于 540px，
  // 直到用户碰一下手柄才触发原有的拖拽夹取逻辑。
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncConstrainedRatio = () => {
      const rect = el.getBoundingClientRect();
      const total = isRow ? rect.width : rect.height;
      const next = clampRatioToMinSizes(node.ratio, total, firstMinPx, secondMinPx);
      setConstrainedRatio((current) => (Math.abs(current - next) < 0.0001 ? current : next));
    };
    syncConstrainedRatio();
    const observer = new ResizeObserver(syncConstrainedRatio);
    observer.observe(el);
    return () => observer.disconnect();
  }, [node.ratio, isRow, firstMinPx, secondMinPx]);

  const { dragRatio, onResizeStart } = useSplitDrag({
    node,
    containerRef,
    isRow,
    isVisible,
    minSizeOf: visibleMinSize,
  });
  // 别的分隔条拖动时连带补偿到本分支的临时比例。
  const previewRatio = useSplitDragPreviewRatio(node.path);

  return (
    <div
      ref={containerRef}
      className={`flex min-h-0 min-w-0 flex-1 ${isRow ? "flex-row" : "flex-col"}`}
    >
      <div
        ref={firstSlotRef}
        className={`${PANE_SLOT_CLASS} ${firstShown ? (firstFills ? "flex-1" : "") : "hidden"} ${slide.slotClass(0)}`}
        style={
          slide.slotStyle(0) ??
          (firstVisible && !firstFills
            ? { flex: `0 0 ${(dragRatio ?? previewRatio ?? constrainedRatio) * 100}%` }
            : undefined)
        }
        {...slide.slotAttrs(0)}
      >
        <div className={PANE_SLOT_INNER_CLASS} style={slide.innerStyle(0)}>
          <LayoutNodeView
            key={nodeIdentity(node.children[0])}
            node={node.children[0]}
            isVisible={slide.visibilityFor(0)}
          />
        </div>
      </div>
      {firstVisible && secondVisible ? (
        <PaneSplitter
          orientation={isRow ? "vertical" : "horizontal"}
          onResizeStart={onResizeStart}
        />
      ) : null}
      <div
        ref={secondSlotRef}
        className={`${PANE_SLOT_CLASS} ${secondShown ? "flex-1" : "hidden"} ${slide.slotClass(1)}`}
        style={slide.slotStyle(1)}
        {...slide.slotAttrs(1)}
      >
        <div className={PANE_SLOT_INNER_CLASS} style={slide.innerStyle(1)}>
          <LayoutNodeView
            key={nodeIdentity(node.children[1])}
            node={node.children[1]}
            isVisible={slide.visibilityFor(1)}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * memo 是拖拽流畅的另一半：分支自己重渲时，两侧子树的 `node` 仍是布局树上原来的对象，
 * 比对后整片子树直接复用，不会跟着重建。
 */
const LayoutNodeView = memo(function LayoutNodeView({
  node,
  isVisible,
}: {
  node: WorkspaceRenderNode;
  isVisible: LeafVisibility;
}) {
  if (node.type === "leaf") return <LeafSlot leafId={node.leafId} />;
  return <LayoutBranchView node={node} isVisible={isVisible} />;
});

function nodeHasVisibleLeaf(
  node: WorkspaceRenderNode,
  isVisible: (leafId: WorkspaceLeafId) => boolean,
): boolean {
  if (node.type === "leaf") return isVisible(node.leafId);
  return (
    nodeHasVisibleLeaf(node.children[0], isVisible) ||
    nodeHasVisibleLeaf(node.children[1], isVisible)
  );
}

/** 同级子节点的稳定身份：叶子用 leafId，分支用 path——给 React 复用纤维，少卸一次。 */
function nodeIdentity(node: WorkspaceRenderNode): string {
  return node.type === "leaf" ? node.leafId : `split:${node.path.join(".")}`;
}

/**
 * 对话工作区的布局树渲染入口。
 *
 * 文件树、对话区、编辑器的**每一个分屏组**、以及打开着的插件工作区，都是同一棵
 * row/column 树上的叶子，因此「把某个终端分屏摆到文件树下面、代码分屏留在右边」这类
 * 排布是天然可表达的。排布本身住在 `workspaceLayoutStore`，这里只负责把树摊成 flex
 * 盒子并接住拖拽。
 */
export function ChatWorkspaceLayoutView({
  layout,
  editMode = false,
}: {
  layout: ChatPaneLayout;
  editMode?: boolean;
}) {
  const { root, editorPanelHidden, hiddenPanes } = layout;
  // 等待滑出后再摘掉的块（插件 / 编辑器分屏）按隐藏处理，布局分支据此播放滑出。
  const closing = usePaneCloseSlideStore((s) => s.closing);
  const isVisible = useMemo<LeafVisibility>(() => {
    const base = visibleLeafFilter(hiddenPanes);
    return closing.size === 0 ? base : (leafId) => base(leafId) && !closing.has(leafId);
  }, [hiddenPanes, closing]);

  return (
    <div className={CHAT_WORKSPACE_PANE_FRAME_CLASS}>
      {!editorPanelHidden && <EditorWorkspaceEffects />}
      {root ? <LayoutNodeView node={root} isVisible={isVisible} /> : null}
      {editMode ? <LayoutEditorPage /> : null}
      <ChatPeekLayer editorPanelHidden={editorPanelHidden} suspended={editMode} />
    </div>
  );
}
