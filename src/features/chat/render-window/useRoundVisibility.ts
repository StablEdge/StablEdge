/**
 * 阶段 2a：已完成轮次离屏时跳过样式、布局与绘制（`content-visibility: auto`）。
 *
 * 占位高度只用该轮实测过的高度（`contain-intrinsic-size: auto <px>`），从未测量过的轮次
 * 不加，占位永远是真实值，不会重蹈"估算高度"的覆辙。高度按 round id 缓存在本列表实例里，
 * 轮次被窗口裁掉后再挂回来仍能用上次的实测值。最新一轮（含流式轮、吸顶轮）不加，避免与
 * 贴底和最新轮填充互相影响。节点仍在 DOM 中，查找、选择、复制不受影响。
 *
 * 样式直接写在 DOM 上而不是经由 React props：测量来自 ResizeObserver 回调，走 state 会让
 * 每次测量都触发一轮列表重渲。
 *
 * 标签保活用 display:none。WebKit 在容器重新显示时不会给被 c-v 跳过的子树重新标脏，子孙停在
 * 零高的旧几何上（WebKit bug 321501），表现为切回标签后顶部大片空白。所以监听内容容器从 0 尺寸
 * 变回可见的那一刻：先清掉全部跳过、强制一次完整布局，再重新登记让测量回调把跳过加回去。
 *
 * 对话区换宽度档、换对话字号或字体时缓存的高度全部作废：离屏轮次被跳过布局，不会自己重量，
 * 滚回去时占位和真实高度对不上就会跳。所以 `layoutKey` 一变就清缓存，走上面同一套重新登记。
 *
 * 视口附近（上下各半屏）的轮次不加跳过：`content-visibility: auto` 即使在屏上也带 paint / layout
 * containment，超出本轮盒子的绘制会被裁掉，外边距也不再穿过本轮折叠，屏上历史轮和最新轮
 * 的留白就会不一致（来信轮顶部留白问题）。用 IntersectionObserver（以滚动容器为根）判定「靠近视口」：靠近时清掉跳过，和最新轮
 * 一样按普通块排版和绘制；远离后再按实测高度加回。没收到过交叉回调的轮次按「不靠近」处理。
 */
import { useLayoutEffect, useRef } from "react";

/** 「靠近视口」的判定外扩：上下各半屏，和浏览器对 content-visibility:auto 的渲染外扩相当。 */
const NEAR_VIEWPORT_MARGIN = "50% 0px";

/**
 * 占位高度按 content-box 量：`contain-intrinsic-size` 定的是 content-box，轮次又带 `pt-6`。离屏轮次
 * 没有「上次记住的尺寸」时（靠近视口时清掉了跳过，离开时一加上就被跳过）浏览器用这个 px 值，按
 * border-box 回填会让它每帧长一个内边距，ResizeObserver 死循环、滚动锚定每帧改 scrollTop，
 * 屏上文字高速抖动。12-09 在 Edge 158 上复现（mac 分支 §72 同因）。
 */
export function measuredRoundHeight(entry: ResizeObserverEntry): number {
  return entry.contentBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
}

function applySkip(element: HTMLElement, height: number): void {
  element.style.contentVisibility = "auto";
  element.style.containIntrinsicSize = `auto ${Math.round(height)}px`;
}

function clearSkip(element: HTMLElement): void {
  element.style.removeProperty("content-visibility");
  element.style.removeProperty("contain-intrinsic-size");
}

/** 容器重新可见：清掉跳过、强制布局，再重新登记历史轮次，由首次测量回调重新加上跳过。 */
export function revealSkippedRounds(
  content: HTMLElement,
  observer: ResizeObserver,
  latestRoundId: string | null,
): void {
  const rounds = Array.from(content.querySelectorAll<HTMLElement>("[data-round-id]"));
  for (const element of rounds) clearSkip(element);
  void content.offsetHeight;
  for (const element of rounds) {
    if (element.dataset.roundId === latestRoundId) continue;
    observer.unobserve(element);
    observer.observe(element);
  }
}

export function useRoundVisibility(
  contentWrapRef: React.RefObject<HTMLDivElement | null>,
  latestRoundId: string | null,
  /** 已挂载轮次 id 的拼接串，挂载集合变化时重新登记。 */
  mountedRoundsKey: string,
  /** 影响轮次高度的排版（宽度档、对话字号字体）；变化时清掉实测高度缓存。 */
  layoutKey: string | null = null,
  /** 滚动容器，作「靠近视口」判定的根；不给时以窗口视口为根。 */
  scrollRootRef: React.RefObject<HTMLElement | null> | null = null,
): void {
  const heightsRef = useRef(new Map<string, number>());
  const observerRef = useRef<ResizeObserver | null>(null);
  const nearObserverRef = useRef<IntersectionObserver | null>(null);
  const nearRef = useRef(new Set<Element>());
  const nearTargetsRef = useRef(new Set<Element>());
  const latestRef = useRef(latestRoundId);
  latestRef.current = latestRoundId;
  const layoutKeyRef = useRef(layoutKey);

  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const content = contentWrapRef.current;
    let contentHidden = false;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        if (element === content) {
          const hidden = !(entry.contentRect.width > 0 && entry.contentRect.height > 0);
          if (contentHidden && !hidden) revealSkippedRounds(element, observer, latestRef.current);
          contentHidden = hidden;
          continue;
        }
        const roundId = element.dataset.roundId;
        if (!roundId || roundId === latestRef.current) continue;
        const height = measuredRoundHeight(entry);
        if (!(height > 0)) continue;
        heightsRef.current.set(roundId, height);
        if (!near.has(element)) applySkip(element, height);
      }
    });
    const near = nearRef.current;
    const nearTargets = nearTargetsRef.current;
    const nearObserver =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const element = entry.target as HTMLElement;
                const roundId = element.dataset.roundId;
                if (!roundId) continue;
                if (entry.isIntersecting) {
                  near.add(element);
                  clearSkip(element);
                  continue;
                }
                near.delete(element);
                const cached = heightsRef.current.get(roundId);
                if (roundId !== latestRef.current && cached !== undefined) {
                  applySkip(element, cached);
                }
              }
            },
            { root: scrollRootRef?.current ?? null, rootMargin: NEAR_VIEWPORT_MARGIN },
          );
    if (content) observer.observe(content);
    observerRef.current = observer;
    nearObserverRef.current = nearObserver;
    return () => {
      observer.disconnect();
      nearObserver?.disconnect();
      near.clear();
      nearTargets.clear();
      observerRef.current = null;
      nearObserverRef.current = null;
    };
  }, [contentWrapRef, scrollRootRef]);

  useLayoutEffect(() => {
    if (layoutKeyRef.current === layoutKey) return;
    layoutKeyRef.current = layoutKey;
    heightsRef.current.clear();
    const content = contentWrapRef.current;
    const observer = observerRef.current;
    if (content && observer) revealSkippedRounds(content, observer, latestRef.current);
  }, [contentWrapRef, layoutKey]);

  useLayoutEffect(() => {
    const content = contentWrapRef.current;
    const observer = observerRef.current;
    const nearObserver = nearObserverRef.current;
    if (!content) return;
    // 已卸载的轮次退出「靠近视口」登记，免得窗口裁掉的旧节点一直挂在观察器里。
    for (const element of Array.from(nearTargetsRef.current)) {
      if (element.isConnected) continue;
      nearTargetsRef.current.delete(element);
      nearRef.current.delete(element);
      nearObserver?.unobserve(element);
    }
    for (const element of content.querySelectorAll<HTMLElement>("[data-round-id]")) {
      const roundId = element.dataset.roundId;
      if (!roundId) continue;
      if (nearObserver && !nearTargetsRef.current.has(element)) {
        nearTargetsRef.current.add(element);
        nearObserver.observe(element);
      }
      if (roundId === latestRoundId) {
        clearSkip(element);
        continue;
      }
      const cached = heightsRef.current.get(roundId);
      if (cached !== undefined) {
        if (!element.style.contentVisibility && !nearRef.current.has(element)) {
          applySkip(element, cached);
        }
        observer?.observe(element);
      } else {
        // 重新登记才会收到首次测量回调（例如刚从"最新轮"变成历史轮的那一轮）。
        observer?.unobserve(element);
        observer?.observe(element);
      }
    }
  }, [contentWrapRef, latestRoundId, mountedRoundsKey]);
}
