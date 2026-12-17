/**
 * 示例卡查看浮层（单例）：挂在示例卡区，按 store 里当前打开的那张卡渲染到 body。
 *
 * - 外框、标题行、状态卡由宿主画；内容是插件页面（PluginSurfaceHost，surfaceKind = starter_view）。
 * - 会话随浮层挂载签发、卸载回收；换卡或重开以 `seq` 为 key，是全新的一个浮层。
 * - 页面的 `ui.close` / `starter_view.apply` 先回应答再关；apply 走会话绑定的那张卡。
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { PluginStarterCard } from "../../../../generated/commands";
import { useOverlayBrowserAvoidance } from "../../../../shared/ui/overlay/browserAvoidance";
import { selectIsDark, useThemeStore } from "../../../../stores/themeStore";
import type { AvailablePluginWorkspace } from "../../../plugin-workspace/pluginWorkspaceCatalog";
import { loadPluginMessages } from "../../../plugin-workspace/pluginWorkspaceLabels";
import { PLUGIN_SURFACE_KIND } from "../../../plugin-workspace/surface/pluginSurfaceConstants";
import { PluginSurfaceHost } from "../../../plugin-workspace/surface/PluginSurfaceHost";
import type { PluginCardClickDeps } from "../pluginCardActions";
import { StarterViewHeader, StarterViewStateCard } from "./StarterViewFrame";
import { applyStarterView } from "./starterViewApply";
import {
  createStarterViewBridgeHandler,
  starterViewMethodRouter,
} from "./starterViewBridgeHandler";
import {
  STARTER_VIEW_BODY_CLASS,
  STARTER_VIEW_CLOSE_AFTER_REPLY_MS,
  STARTER_VIEW_FRAME_CLASS,
  STARTER_VIEW_FRAME_IFRAME_CLASS,
  STARTER_VIEW_PHASE,
  STARTER_VIEW_POPOVER_ATTR,
  STARTER_VIEW_TEST_ID,
} from "./starterViewConstants";
import {
  loadStarterViewDefinition,
  useStarterViewDismiss,
  useStarterViewPlacement,
  useStarterViewSession,
} from "./starterViewHooks";
import {
  closeStarterView,
  closeStarterViewIfCurrent,
  useStarterViewStore,
  type StarterViewActive,
  type StarterViewCloseOptions,
} from "./starterViewStore";

export interface StarterViewPopoverProps {
  /** 当前卡位里的插件卡（最新解析）：apply 时在这里重核绑定的那张卡。 */
  cards: readonly PluginStarterCard[];
  /** 和点卡片同一套依赖。 */
  clickDeps: PluginCardClickDeps;
}

export function StarterViewPopover(props: StarterViewPopoverProps) {
  const active = useStarterViewStore((state) => state.active);
  if (!active) return null;
  return createPortal(
    <StarterViewPanel key={active.seq} active={active} {...props} />,
    document.body,
  );
}

/** 用 ref 读最新值：handler 只随会话重建，卡片列表和主题、语言变了不重建。 */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

interface StarterViewPanelProps extends StarterViewPopoverProps {
  active: StarterViewActive;
}

function StarterViewPanel({ active, cards, clickDeps }: StarterViewPanelProps) {
  const { seq, card } = active;
  const frameRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const placement = useStarterViewPlacement(active);
  // 位置已夹在对话列内；万一压到内置浏览器（列比浮层还窄）才让浏览器让位。
  useOverlayBrowserAvoidance(true, { overlayRef: frameRef });
  useStarterViewDismiss(frameRef, active);
  const { session, phase, retry, markReady, markCrashed } = useStarterViewSession(card);
  const { i18n } = useTranslation();
  const isDark = useThemeStore(selectIsDark);
  const latest = useLatest({ cards, clickDeps, isDark, language: i18n.language });

  // 打开即把焦点放进浮层，Tab 从标题行开始。
  useEffect(() => {
    frameRef.current?.focus({ preventScroll: true });
  }, []);

  // 关浮层会拆掉 iframe：放到下一个宏任务里，应答已经发出。
  const closeAfterReply = useCallback(
    (options: StarterViewCloseOptions = {}) => {
      window.setTimeout(
        () => closeStarterViewIfCurrent(seq, options),
        STARTER_VIEW_CLOSE_AFTER_REPLY_MS,
      );
    },
    [seq],
  );

  // 同一条会话只查一次插件定义（ready、Worker 调用、语言切换共用）。
  const definition = useMemo(() => {
    let cached: Promise<AvailablePluginWorkspace | null> | null = null;
    return () => {
      if (!session) return Promise.resolve(null);
      cached ??= loadStarterViewDefinition(session.pluginId, session.workspaceId);
      return cached;
    };
  }, [session]);

  const handler = useMemo(() => {
    if (!session) return null;
    return createStarterViewBridgeHandler({
      session,
      definition,
      language: () => latest.current.language,
      isDark: () => latest.current.isDark,
      onReady: markReady,
      onClose: () => closeAfterReply({ restoreFocus: true }),
      apply: async (instanceId) => {
        try {
          return await applyStarterView(instanceId, {
            cards: () => latest.current.cards,
            clickDeps: () => latest.current.clickDeps,
          });
        } finally {
          // 执行了、卡没了、插件停用了都关：这个浮层的 apply 只认一次。
          closeAfterReply();
        }
      },
    });
  }, [closeAfterReply, definition, latest, markReady, session]);

  const pluginId = card.pluginId;
  const loadLocaleBundle = useCallback(
    async (language: string) => {
      const resolved = await definition();
      return loadPluginMessages({ pluginId, i18n: resolved?.i18n ?? null }, language);
    },
    [definition, pluginId],
  );
  const initialContext = useMemo(
    () => (session ? { starter_view: session.initialContext } : undefined),
    [session],
  );

  return (
    <div
      ref={frameRef}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      className={STARTER_VIEW_FRAME_CLASS}
      style={{
        left: placement.left,
        top: placement.top,
        width: placement.width,
        height: placement.height,
      }}
      data-testid={STARTER_VIEW_TEST_ID.POPOVER}
      data-placement={placement.mode}
      {...{ [STARTER_VIEW_POPOVER_ATTR]: "" }}
    >
      <StarterViewHeader
        card={card}
        titleId={titleId}
        onClose={() => closeStarterView({ restoreFocus: true })}
      />
      <div className={STARTER_VIEW_BODY_CLASS}>
        {session && handler && phase !== STARTER_VIEW_PHASE.CRASHED && (
          <PluginSurfaceHost
            key={session.instanceId}
            pluginId={session.pluginId}
            workspaceId={session.workspaceId}
            instanceId={session.instanceId}
            surfaceKind={PLUGIN_SURFACE_KIND.STARTER_VIEW}
            nonce={session.nonce}
            url={session.url}
            bridgeVersion={session.bridgeVersion}
            title={session.title}
            handler={handler}
            methodRouter={starterViewMethodRouter}
            initialContext={initialContext}
            loadLocaleBundle={loadLocaleBundle}
            onCrash={markCrashed}
            frameClassName={STARTER_VIEW_FRAME_IFRAME_CLASS}
          />
        )}
        <StarterViewStateCard phase={phase} onRetry={retry} />
      </div>
    </div>
  );
}
