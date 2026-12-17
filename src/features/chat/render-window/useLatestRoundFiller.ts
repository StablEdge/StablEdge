/**
 * 让最新一轮至少占满一个视口，用户气泡才能被推到视口顶部（Cursor 式置顶）。
 *
 * 直接给最新一轮写 `min-height`，而不是在内容末尾放一块按 React state 计算高度的填充：
 * 填充总比内容晚一帧缩回，流式长高时视口先跟着往下贴、下一帧又被 scrollHeight 收缩
 * 拉回，表现为贴底抖动。`min-height` 下最新一轮在占满视口之前长高不改变 scrollHeight，
 * 只有视口高度或尾部高度变化（窗口缩放、输入框变高）才需要重算，且在 ResizeObserver
 * 回调里同步写 DOM，与贴底滚动落在同一帧。
 *
 * 目标：滚到最底时最新一轮的顶边正好对齐视口顶边（与 sticky top-0 的吸附位置一致；
 * 滚动容器因此不能有上内边距，上边距放在内容列上）。
 * 低了会露出上一轮；高了 sticky 置顶块会下移盖住回复开头，内容超出一屏时气泡还会跳。
 * 可滚动高度里有不少难以逐项推算的贡献（间距、输入区占位、内边距、溢出的浮层），
 * 所以直接按浏览器给出的最大滚动位置校准：差多少就从 min-height 里补多少。
 */
import { useLayoutEffect } from "react";
import { chatTrace } from "./trace";

export function useLatestRoundFiller(
  scrollContainerRef: React.RefObject<HTMLDivElement | null>,
  contentWrapRef: React.RefObject<HTMLDivElement | null>,
  latestRoundId: string | null,
): void {
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const content = contentWrapRef.current;
    if (!container || !content || !latestRoundId) return;
    let latest: HTMLElement | null = null;
    for (const row of content.querySelectorAll<HTMLElement>("[data-round-id]")) {
      if (row.dataset.roundId === latestRoundId) latest = row;
    }
    if (!latest) return;
    const round = latest;
    const measure = () => {
      const originTop = container.getBoundingClientRect().top - container.scrollTop;
      const roundTop = round.getBoundingClientRect().top - originTop;
      // 内容不足一屏时 scrollHeight 被钳到 clientHeight，按内容列实际底边估算，
      // 保证一次校准到位，而不是每次 ResizeObserver 回调只挪一点。
      const contentExtent =
        content.getBoundingClientRect().bottom -
        originTop +
        (parseFloat(getComputedStyle(container).paddingBottom) || 0);
      const scrollExtent =
        container.scrollHeight > container.clientHeight
          ? Math.max(container.scrollHeight, contentExtent)
          : contentExtent;
      const maxScrollTop = scrollExtent - container.clientHeight;
      // >0：滚到底时这一轮顶边越过视口顶边，min-height 要减；<0：上一轮露出来，要加。
      const overshoot = maxScrollTop - roundTop;
      if (Math.abs(overshoot) < 1) return;
      // 内容已自然超出 min-height 时，越过视口顶边是正常的长回复，不再收缩。
      const minHeight = parseFloat(round.style.minHeight) || 0;
      if (overshoot > 0 && round.offsetHeight > minHeight + 1) return;
      // 向上取整：宁可越过 1px 以内（被置顶块背景盖住），也不露出上一轮的一条缝。
      const next = `${Math.max(0, Math.ceil(round.offsetHeight - overshoot))}px`;
      if (round.style.minHeight === next) return;
      chatTrace("filler.calibrate", {
        overshoot: Math.round(overshoot),
        roundHeight: round.offsetHeight,
        minHeight: next,
        maxScrollTop,
        roundTop: Math.round(roundTop),
      });
      round.style.minHeight = next;
    };
    measure();
    if (typeof ResizeObserver === "undefined")
      return () => round.style.removeProperty("min-height");
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(content);
    return () => {
      observer.disconnect();
      round.style.removeProperty("min-height");
    };
  }, [contentWrapRef, latestRoundId, scrollContainerRef]);
}
