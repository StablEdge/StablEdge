/**
 * 聊天主面板的滚动控制：只在用户输入或主动定位时锁定，流式出字与布局变化不算用户滚动。
 * 正常跟随时同步贴底；回看期间进入底部容差才恢复，不能把页面变矮引起的夹紧当成主动回底。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  distanceFromBottom,
  isNearBottom,
  maxScrollTop,
  pinToBottom,
  SCROLL_KEYS,
  shouldShowScrollButton,
  shouldLockForWheel,
  shouldLockForTouchMove,
  scrollMetricsOf,
} from "./chatScrollLogic";
import { chatTrace, scrollSnapshot } from "../../features/chat/render-window/trace";
import { createNavigationHold, NO_HOLD } from "../../features/chat/render-window/navigationHold";
import { isPositionHeld } from "../../features/chat/render-window/elementPositionHold";
import { bindReadingLock, notifyFollow } from "../../features/chat/render-window/readingPosition";
import {
  readViewportAnchor,
  restoreViewportAnchor,
  saveThreadViewport,
  takeThreadViewport,
} from "../../features/chat/keep-alive";
import { isMacOS } from "../../platform/os";

/**
 * macOS 触控板：每个 wheel 事件只滚几像素，流式中从底部往上滑永远落在「接近底部」的 30px 容差里：
 * 上滑不锁、scroll 事件又解锁、内容一长 ResizeObserver 就贴回底部，表现为高频来回抽动、时不时弹回最底。
 * mac 上只要是往上的 wheel（含惯性）就退出跟随，且上滑意图窗口内不按几何解锁。保护清单 §69。
 */
const MAC_TRACKPAD_UPWARD_LOCK = isMacOS();

/** 用户滚动输入（滚轮 / 触摸 / 按键 / 松开指针）之后，多久内的 scroll 事件仍算用户所为。 */
const USER_SCROLL_INTENT_WINDOW_MS = 400;
/** 滚动停下多久后记录视口锚点（供标签被卸载后重新挂载时还原）。 */
const VIEWPORT_ANCHOR_IDLE_MS = 150;

/** 整轮容器（含画在气泡上方的模型切换分割线）；置顶时对齐它，分割线才不会被滚出视口。 */
const ROUND_SELECTOR = "[data-round-id]";

interface UseChatScrollOptions {
  /** 非活动标签保留 hook 状态，但不绑定 DOM 监听或触发滚动。 */
  enabled?: boolean;
  /** 影响"是否需要回到底部"的渲染态依赖，参与 effect 依赖列表。 */
  contentVersion: ReadonlyArray<unknown>;
  /** 流式状态变化时也尝试贴底。 */
  isStreaming: boolean;
  /** 本人发送时置顶；null 表示无本人发送（包括后台送达），未传则不区分开流来源。 */
  latestUserTurnId?: string | null;
  /** 视图在后台被卸载时按此 key 记下视口，重新挂载后还原；不传则不记。 */
  viewportKey?: string | null;
}

export interface ChatScrollHandle {
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  contentWrapRef: React.RefObject<HTMLDivElement | null>;
  messagesEndRef: React.RefObject<HTMLDivElement | null>;
  /** 当前是否需要展示"回到底部"按钮。 */
  showScrollBtn: boolean;
  /**
   * 命令式贴底。`immediate` 同步触发（否则下一帧，避免与正在写入的 DOM 竞争）；
   * `smooth` 用平滑动画（默认 `auto` 即时，适合流式持续贴底）。
   */
  scrollToBottom: (opts?: { immediate?: boolean; smooth?: boolean }) => void;
  /** 回到底部：先解锁再滚动。 */
  resumeAutoScroll: () => void;
  /**
   * 程序化离开底部（导航跳转 / 搜索定位）前调用，先锁定自动贴底。给了 `onCancel` 还会持有（见
   * navigationHold）：定位期间底部容差内的 scroll 不解锁，返回的函数在定位结束后交还。
   */
  lockAutoScroll: (onCancel?: () => void) => () => void;
}

/**
 * `useChatScroll`：把原 `ChatView` 中"滚动容器 + 自动贴底锁 + 回到底部按钮"
 * 三件事收敛到一处。返回的 ref 与命令均可直接挂载到 JSX 节点上。
 */
export function useChatScroll({
  enabled = true,
  contentVersion,
  isStreaming,
  latestUserTurnId,
  viewportKey = null,
}: UseChatScrollOptions): ChatScrollHandle {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentWrapRef = useRef<HTMLDivElement>(null);
  const autoScrollLockedRef = useRef(false);
  const touchStartYRef = useRef(0);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [navHold] = useState(createNavigationHold);

  const savedScrollTopRef = useRef<number | null>(null);
  const savedFollowingRef = useRef(true);
  const restoredThisCommitRef = useRef(false);
  const anchoredUserTurnIdRef = useRef<string | null>(null);
  const topAnchorActiveRef = useRef(false);
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const anchorSeenEnabledRef = useRef<boolean | null>(null); // 置顶判断上次看到的 enabled
  const viewportAnchorRef = useRef<{ roundId: string; offset: number } | null>(null);
  const viewportRestoreCheckedRef = useRef(false);
  /** 已排队的非平滑贴底帧：流式期间一帧内多次内容变化只贴一次。 */
  const pendingPinFrameRef = useRef(0);

  const scrollToBottom = useCallback(
    (opts?: { immediate?: boolean; smooth?: boolean; reason?: string }) => {
      const behavior: ScrollBehavior = opts?.smooth ? "smooth" : "auto";
      const doScroll = () => {
        if (!opts?.smooth) pendingPinFrameRef.current = 0;
        const el = scrollContainerRef.current;
        if (!el) return;
        // 跟随贴底排在下一帧：排队之后才加上的锁（导航定位 / 钉住元素）也要作数，否则会被拉回底部。
        const paused =
          autoScrollLockedRef.current || topAnchorActiveRef.current || isPositionHeld(el);
        if (!opts?.smooth && !opts?.immediate && paused) return;
        if (!opts?.smooth && distanceFromBottom(scrollMetricsOf(el)) <= 1) return;
        const reason = opts?.reason ?? "command";
        chatTrace("scroll.toBottom", { reason, behavior, ...scrollSnapshot(el) });
        if (opts?.smooth) el.scrollTo({ top: el.scrollHeight, behavior });
        else pinToBottom(el);
      };
      if (opts?.immediate) doScroll();
      else if (opts?.smooth) requestAnimationFrame(doScroll);
      else if (!pendingPinFrameRef.current)
        pendingPinFrameRef.current = requestAnimationFrame(doScroll);
    },
    [],
  );

  useEffect(
    () => () => {
      if (pendingPinFrameRef.current) cancelAnimationFrame(pendingPinFrameRef.current);
    },
    [],
  );

  const resumeFollowing = useCallback(() => {
    setShowScrollBtn(false);
    autoScrollLockedRef.current = false;
    topAnchorActiveRef.current = false;
    // 被夹到底时再次主动回底没有 scroll 事件，也要让延后的折叠恢复。
    notifyFollow(scrollContainerRef.current);
  }, []);

  const resumeAutoScroll = useCallback(() => {
    navHold.cancel("resume-button");
    resumeFollowing();
    scrollToBottom({ smooth: true, reason: "resume-button" });
  }, [navHold, resumeFollowing, scrollToBottom]);

  const lockAutoScroll = useCallback(
    (onCancel?: () => void) => {
      if (!autoScrollLockedRef.current) chatTrace("scroll.lock", { reason: "programmatic" });
      autoScrollLockedRef.current = true;
      topAnchorActiveRef.current = false;
      return onCancel ? navHold.begin(onCancel) : NO_HOLD;
    },
    [navHold],
  );

  useEffect(() => {
    if (!enabled) return;
    const el = scrollContainerRef.current;
    if (!el) return;

    const unbind = bindReadingLock(el, autoScrollLockedRef);
    const metrics = () => scrollMetricsOf(el);
    // 切走时 cleanup 在 display:none 之后才跑（scrollTop 读成 0），用最后一次 scroll 事件的位置。
    let lastScrollTop = el.scrollTop;

    // 最近一次真实用户滚动输入的时间；按住指针（拖滚动条 / 拖选文字）期间视为持续输入。
    let lastUserInputAt = Number.NEGATIVE_INFINITY;
    // 最近一次往上的 wheel（只在 mac 上用，§69）。
    let lastUpwardWheelAt = Number.NEGATIVE_INFINITY;
    let pointerDown = false;
    // 用户一动就交还滚动：导航定位的持有作废，之后照几何规则锁定或解锁。
    const markUserInput = () => {
      lastUserInputAt = performance.now();
      navHold.cancel("user-input");
    };
    const userIsScrolling = () =>
      pointerDown || performance.now() - lastUserInputAt < USER_SCROLL_INTENT_WINDOW_MS;

    let anchorTimer = 0;
    const onScroll = () => {
      const m = metrics();
      // 原阅读位置超出新上限是布局夹紧，不是主动回底。scrollTop 可有小数，高度是整数。
      const clamped = autoScrollLockedRef.current && Math.floor(lastScrollTop) > maxScrollTop(m);
      lastScrollTop = m.scrollTop;
      window.clearTimeout(anchorTimer);
      anchorTimer = window.setTimeout(() => {
        viewportAnchorRef.current = readViewportAnchor(el);
      }, VIEWPORT_ANCHOR_IDLE_MS);
      setShowScrollBtn(clamped || shouldShowScrollButton(m));
      if (isNearBottom(m)) {
        // 持有期间的 scroll 是定位自己引起的（用户输入会先撤销持有），落在底部容差内也不解锁。
        if (navHold.active() || clamped) return;
        // mac 触控板正在往上滑：还在容差内也不解锁，否则会被贴回底部（§69）。
        if (
          MAC_TRACKPAD_UPWARD_LOCK &&
          performance.now() - lastUpwardWheelAt < USER_SCROLL_INTENT_WINDOW_MS
        )
          return;
        if (autoScrollLockedRef.current)
          chatTrace("scroll.unlock", { reason: "scroll-event", ...m });
        autoScrollLockedRef.current = false;
        topAnchorActiveRef.current = false;
        return;
      }
      if (!autoScrollLockedRef.current && userIsScrolling() && !isPositionHeld(el)) {
        chatTrace("scroll.lock", { reason: "scroll-event", ...m });
        autoScrollLockedRef.current = true;
      }
    };

    const onWheel = (e: WheelEvent) => {
      markUserInput();
      if (MAC_TRACKPAD_UPWARD_LOCK && e.deltaY < 0) {
        lastUpwardWheelAt = performance.now();
        if (!autoScrollLockedRef.current)
          chatTrace("scroll.lock", { reason: "wheel-up-mac", ...metrics() });
        autoScrollLockedRef.current = true;
        return;
      }
      const atBottom = isNearBottom(metrics());
      if (e.deltaY > 0 && atBottom && autoScrollLockedRef.current) resumeFollowing();
      else if (shouldLockForWheel(e.deltaY, atBottom)) autoScrollLockedRef.current = true;
    };
    const onTouchStart = (e: TouchEvent) => {
      markUserInput();
      touchStartYRef.current = e.touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (e: TouchEvent) => {
      markUserInput();
      const y = e.touches[0]?.clientY ?? 0;
      // 手指下移（deltaY>0）= 内容上滚 / 回看历史。
      if (shouldLockForTouchMove(y - touchStartYRef.current, isNearBottom(metrics()))) {
        autoScrollLockedRef.current = true;
      }
      touchStartYRef.current = y;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (SCROLL_KEYS.has(e.key)) markUserInput();
      const upKeys = ["ArrowUp", "PageUp", "Home"];
      if (upKeys.includes(e.key) && !isNearBottom(metrics())) {
        autoScrollLockedRef.current = true;
      }
    };
    const onPointerDown = () => {
      pointerDown = true;
      markUserInput();
    };
    const onPointerUp = () => {
      if (!pointerDown) return;
      pointerDown = false;
      markUserInput();
    };

    // 切走应用 / 最小化时贴底的 rAF 与 ResizeObserver 可能没跑上；回来仍在跟随就补一次。
    const onWindowReturn = () => {
      if (document.visibilityState === "hidden") return;
      if (autoScrollLockedRef.current || topAnchorActiveRef.current) return;
      chatTrace("scroll.toBottom", { reason: "window-return", ...metrics() });
      pinToBottom(el);
      requestAnimationFrame(() => {
        if (!autoScrollLockedRef.current && !topAnchorActiveRef.current) pinToBottom(el);
      });
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("focus", onWindowReturn);
    document.addEventListener("visibilitychange", onWindowReturn);

    // 贴底时尺寸变化（流式长高、晚排版、输入框变高、切回时容器才有高度）不触发 scroll 事件。
    // 回调在布局后、绘制前执行，同步贴到底不留容差，否则流式内容会先欠几十像素再一次跳过去。
    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (autoScrollLockedRef.current || topAnchorActiveRef.current) return;
            if (isPositionHeld(el) || distanceFromBottom(metrics()) <= 1) return;
            chatTrace("scroll.toBottom", { reason: "resize", ...metrics() });
            pinToBottom(el);
          });
    resizeObserver?.observe(el);
    if (contentWrapRef.current) resizeObserver?.observe(contentWrapRef.current);

    return () => {
      unbind();
      savedScrollTopRef.current = lastScrollTop;
      savedFollowingRef.current = !autoScrollLockedRef.current;
      window.clearTimeout(anchorTimer);
      resizeObserver?.disconnect();
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("focus", onWindowReturn);
      document.removeEventListener("visibilitychange", onWindowReturn);
    };
  }, [enabled, navHold, resumeFollowing]);

  useLayoutEffect(() => {
    const wasEnabled = anchorSeenEnabledRef.current;
    anchorSeenEnabledRef.current = enabled;
    if (latestUserTurnId === null) topAnchorActiveRef.current = false;
    if (!enabled || !latestUserTurnId || anchoredUserTurnIdRef.current === latestUserTurnId) return;
    // 只有活动中刚发送才置顶；加载历史、切回时已开始的轮次都不打断原来的跟随状态。
    if (!isStreamingRef.current || wasEnabled === false) {
      anchoredUserTurnIdRef.current = latestUserTurnId;
      return;
    }
    navHold.cancel("send");
    topAnchorActiveRef.current = true;
    let frame = 0;
    let attempts = 0;
    const placeUserAtTop = (): boolean => {
      const container = scrollContainerRef.current;
      const target = [
        ...(container?.querySelectorAll<HTMLElement>("[data-anchor-role='user']") ?? []),
      ].find((element) => element.dataset.turnId === latestUserTurnId);
      if (!container || !target) return false;
      // 对齐整轮（无分割线时轮顶即吸顶容器顶），退回气泡外的吸顶容器：对齐内层会多滚出上内边距。
      const wrapper = target.parentElement;
      const box =
        target.closest<HTMLElement>(ROUND_SELECTOR) ??
        (wrapper && wrapper !== container ? wrapper : target);
      const top = box.getBoundingClientRect().top - container.getBoundingClientRect().top;
      chatTrace("scroll.placeUserAtTop", {
        turnId: latestUserTurnId,
        top: Math.round(top),
        ...scrollSnapshot(container),
      });
      container.scrollTop += top;
      anchoredUserTurnIdRef.current = latestUserTurnId;
      autoScrollLockedRef.current = false;
      return true;
    };
    const placeWhenReady = () => {
      if (placeUserAtTop()) return;
      attempts += 1;
      if (attempts < 4) frame = requestAnimationFrame(placeWhenReady);
      else topAnchorActiveRef.current = false; // 气泡没挂上就放弃置顶，免得一直挡住贴底
    };
    // 同一帧提交里气泡已经在 DOM 上，绘制前就置顶，避免先盖住间距再滚动。
    if (!placeUserAtTop()) frame = requestAnimationFrame(placeWhenReady);
    return () => cancelAnimationFrame(frame);
  }, [enabled, latestUserTurnId, navHold]);

  // 只在后台被卸载时记：活动中关闭的标签下次打开照常从底部开始。
  useEffect(() => {
    if (!viewportKey) return;
    return () => {
      if (enabledRef.current) return;
      saveThreadViewport(viewportKey, {
        following: savedFollowingRef.current,
        anchorRoundId: viewportAnchorRef.current?.roundId ?? null,
        anchorOffset: viewportAnchorRef.current?.offset ?? 0,
      });
    };
  }, [viewportKey]);

  // 被保活上限卸载后重新挂载：按卸载前的锚点轮次还原；锚点不在 DOM 里时照常贴底。
  useLayoutEffect(() => {
    if (!enabled || viewportRestoreCheckedRef.current) return;
    viewportRestoreCheckedRef.current = true;
    const snapshot = viewportKey ? takeThreadViewport(viewportKey) : undefined;
    const el = scrollContainerRef.current;
    if (!snapshot || snapshot.following || !snapshot.anchorRoundId || !el) return;
    if (!restoreViewportAnchor(el, snapshot.anchorRoundId, snapshot.anchorOffset)) return;
    chatTrace("scroll.remountRestore", {
      roundId: snapshot.anchorRoundId,
      offset: Math.round(snapshot.anchorOffset),
      ...scrollSnapshot(el),
    });
    viewportAnchorRef.current = { roundId: snapshot.anchorRoundId, offset: snapshot.anchorOffset };
    autoScrollLockedRef.current = !isNearBottom(scrollMetricsOf(el));
    restoredThisCommitRef.current = true;
    // 只在首次启用时检查一次；viewportKey 随视图实例固定（ChatView 以 threadId 为 key）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useLayoutEffect(() => {
    if (!enabled || savedScrollTopRef.current === null) return;
    const following = savedFollowingRef.current;
    const savedTop = savedScrollTopRef.current;
    savedScrollTopRef.current = null;

    // 切走时仍在跟流：不要把旧的绝对 scrollTop 还原到已经长高的内容中段。
    const el = scrollContainerRef.current;
    if (!el) return;
    if (following) {
      autoScrollLockedRef.current = false;
      chatTrace("scroll.toBottom", { reason: "tab-restore-following" });
      pinToBottom(el);
      return;
    }

    chatTrace("scroll.tabRestore", { savedTop, ...scrollSnapshot(el) });
    el.scrollTop = Math.min(savedTop, maxScrollTop(el));
    autoScrollLockedRef.current = !isNearBottom(scrollMetricsOf(el));
    restoredThisCommitRef.current = true;
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    if (restoredThisCommitRef.current) {
      restoredThisCommitRef.current = false;
      return;
    }
    if (!autoScrollLockedRef.current && !topAnchorActiveRef.current) {
      scrollToBottom({ reason: "content-change" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ...contentVersion, scrollToBottom]);

  useEffect(() => {
    if (!enabled) return;
    if (!autoScrollLockedRef.current && !topAnchorActiveRef.current) {
      scrollToBottom({ reason: "streaming-change" });
    }
  }, [enabled, isStreaming, scrollToBottom]);

  // 后台开流不打断导航；普通开流仍在底部附近时恢复跟随。
  useEffect(() => {
    if (!isStreaming || latestUserTurnId === null || !navHold.active()) return;
    navHold.cancel("stream-start");
    const el = scrollContainerRef.current;
    if (el && isNearBottom(scrollMetricsOf(el))) autoScrollLockedRef.current = false;
  }, [isStreaming, latestUserTurnId, navHold]);

  return {
    scrollContainerRef,
    contentWrapRef,
    messagesEndRef,
    showScrollBtn,
    scrollToBottom,
    resumeAutoScroll,
    lockAutoScroll,
  };
}
