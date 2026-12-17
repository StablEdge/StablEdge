/**
 * 查看浮层的几个 hook：会话（开 / 关 / 超时 / 重试）、位置、点外面与 Esc 关闭、
 * 示例卡区随对话与卡片列表自动关闭。浮层组件只负责拼装。
 */
import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";
import type { PluginStarterCard, PluginStarterViewSession } from "../../../../generated/commands";
import { logger } from "../../../../platform/log";
import {
  closePluginStarterView,
  openPluginStarterView,
} from "../../../../platform/pluginStarterView";
import { listPluginRecords } from "../../../../platform/pluginWorkspace";
import { overlayPanelBounds } from "../../../../shared/ui/overlay/panelBoundary";
import {
  mapAvailablePluginWorkspaces,
  type AvailablePluginWorkspace,
} from "../../../plugin-workspace/pluginWorkspaceCatalog";
import {
  STARTER_VIEW_MAX_TIMER_MS,
  STARTER_VIEW_PHASE,
  STARTER_VIEW_READY_TIMEOUT_MS,
  type StarterViewPhase,
} from "./starterViewConstants";
import { placeStarterView, type StarterViewPlacement } from "./starterViewPlacement";
import {
  bindStarterViewInstance,
  closeStarterView,
  closeStarterViewIfCurrent,
  unbindStarterViewInstance,
  useStarterViewStore,
  type StarterViewActive,
} from "./starterViewStore";

const LOG_TAG = "[starter-view]";

/** 回收会话：先解绑（迟到的 apply 一律不认），再让宿主吊销 token；失败只记日志。 */
function releaseSession(instanceId: string): void {
  unbindStarterViewInstance(instanceId);
  void closePluginStarterView(instanceId).catch((reason: unknown) => {
    logger.warn(`${LOG_TAG} close failed`, reason);
  });
}

export interface StarterViewSessionState {
  session: PluginStarterViewSession | null;
  phase: StarterViewPhase;
  /** 失败后重开：换一条新会话。 */
  retry: () => void;
  /** 页面发来 `bridge.ready`。 */
  markReady: () => void;
  /** 页面报告崩溃：停止显示，不再自动重开。 */
  markCrashed: () => void;
}

/**
 * 浮层的会话：挂载即开，卸载即关；开失败或 {@link STARTER_VIEW_READY_TIMEOUT_MS} 内没收到
 * `bridge.ready` 转为加载失败（浮层里显示，不弹全局报错）。
 */
export function useStarterViewSession(card: PluginStarterCard): StarterViewSessionState {
  const { pluginId, cardId, source } = card;
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<PluginStarterViewSession | null>(null);
  const [phase, setPhase] = useState<StarterViewPhase>(STARTER_VIEW_PHASE.LOADING);

  useEffect(() => {
    let alive = true;
    let opened: PluginStarterViewSession | null = null;
    setSession(null);
    setPhase(STARTER_VIEW_PHASE.LOADING);
    void openPluginStarterView({ pluginId, cardId, source })
      .then((next) => {
        if (!alive) {
          releaseSession(next.instanceId);
          return;
        }
        opened = next;
        bindStarterViewInstance(next.instanceId, { pluginId, cardId, source });
        setSession(next);
      })
      .catch((reason: unknown) => {
        logger.warn(`${LOG_TAG} open failed`, reason);
        if (alive) setPhase(STARTER_VIEW_PHASE.FAILED);
      });
    return () => {
      alive = false;
      if (opened) releaseSession(opened.instanceId);
    };
  }, [pluginId, cardId, source, attempt]);

  // 从开始加载算起：open 卡住和页面迟迟不 ready 都算加载失败。
  useEffect(() => {
    if (phase !== STARTER_VIEW_PHASE.LOADING) return;
    const timer = window.setTimeout(() => {
      setPhase((current) =>
        current === STARTER_VIEW_PHASE.LOADING ? STARTER_VIEW_PHASE.FAILED : current,
      );
    }, STARTER_VIEW_READY_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [phase, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  // 超时之后才 ready 也照常显示；崩溃了就不再改。
  const markReady = useCallback(
    () =>
      setPhase((current) =>
        current === STARTER_VIEW_PHASE.CRASHED ? current : STARTER_VIEW_PHASE.READY,
      ),
    [],
  );
  const markCrashed = useCallback(() => setPhase(STARTER_VIEW_PHASE.CRASHED), []);
  return { session, phase, retry, markReady, markCrashed };
}

/**
 * 按卡片所属面板（对话列）摆放：先换到面板坐标里算，再换回视口坐标。
 * 面板窄时浮层跟着缩，不伸进旁边的编辑器 / 浏览器；找不到面板时就是整个视口。
 */
function placeWithinPanel(
  anchor: HTMLElement,
  declared: { width: number | undefined; height: number | undefined },
): StarterViewPlacement {
  const bounds = overlayPanelBounds(anchor);
  const rect = anchor.getBoundingClientRect();
  const local = placeStarterView(
    { left: rect.left - bounds.left, top: rect.top - bounds.top, width: rect.width },
    declared,
    { width: bounds.width, height: bounds.height },
  );
  return { ...local, left: local.left + bounds.left, top: local.top + bounds.top };
}

/** 浮层位置：跟着卡片走，窗口缩放、任何容器滚动都重算。 */
export function useStarterViewPlacement(active: StarterViewActive): StarterViewPlacement {
  const { anchor } = active;
  const width = active.card.view?.size.width;
  const height = active.card.view?.size.height;
  const compute = useCallback(
    () => placeWithinPanel(anchor, { width, height }),
    [anchor, width, height],
  );
  const [placement, setPlacement] = useState(compute);
  useLayoutEffect(() => {
    const update = () => setPlacement(compute());
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [compute]);
  return placement;
}

/**
 * 点浮层外面关（不抢焦点）、Esc 关（焦点回查看按钮）。点查看按钮本身不算外面：由按钮自己开关。
 * 焦点在 iframe 里时按键不经过宿主文档，Esc 由页面自己调 `ui.close`。
 */
export function useStarterViewDismiss(
  frameRef: RefObject<HTMLElement | null>,
  active: StarterViewActive,
): void {
  const { trigger } = active;
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (frameRef.current?.contains(target) || trigger.contains(target)) return;
      closeStarterView();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      closeStarterView({ restoreFocus: true });
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [frameRef, trigger]);
}

/**
 * 示例卡区挂这个：切对话、示例卡区卸载（发了消息）时关；打开的那张卡不在当前卡位里
 * （隐藏、插件停用、刷新后没了）时关；动态卡到期时关。
 */
export function useStarterViewAutoClose(
  threadId: string | null,
  slotIds: ReadonlySet<string>,
): void {
  const active = useStarterViewStore((state) => state.active);
  useEffect(() => () => closeStarterView(), [threadId]);

  const activeSlot = active?.slotId ?? null;
  useEffect(() => {
    if (activeSlot !== null && !slotIds.has(activeSlot)) closeStarterView();
  }, [activeSlot, slotIds]);

  const seq = active?.seq ?? null;
  const expiresAt = active?.card.expiresAt ?? null;
  useEffect(() => {
    if (seq === null || expiresAt === null) return;
    const delay = expiresAt - Date.now();
    if (delay <= 0) {
      closeStarterViewIfCurrent(seq);
      return;
    }
    if (delay > STARTER_VIEW_MAX_TIMER_MS) return;
    const timer = window.setTimeout(() => closeStarterViewIfCurrent(seq), delay);
    return () => window.clearTimeout(timer);
  }, [seq, expiresAt]);
}

/**
 * 会话加载的 workspace 的定义（能力、Worker、词表）；插件已停用、没授予界面或读列表失败时为
 * null（失败只记日志，Worker 方法随之拒绝）。
 */
export async function loadStarterViewDefinition(
  pluginId: string,
  workspaceId: string,
): Promise<AvailablePluginWorkspace | null> {
  try {
    const records = await listPluginRecords();
    return (
      mapAvailablePluginWorkspaces(records).find(
        (item) => item.pluginId === pluginId && item.workspace.id === workspaceId,
      ) ?? null
    );
  } catch (reason) {
    logger.warn(`${LOG_TAG} definition load failed`, reason);
    return null;
  }
}
