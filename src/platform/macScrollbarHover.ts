/**
 * macOS 专属：让「悬停才显露」的细滚动条在 WKWebView 里按悬停状态收放。
 *
 * `index.css` 里 `.sd-hover-scroll` / `.sd-sidebar-thread-scroll` 平时把
 * `::-webkit-scrollbar` 收成 0，`:hover` 时展开到 6px（与 domode 相同）。WebView2
 * （Chromium）会随悬停重算该伪元素；**WebKit 不会**：父元素 `:hover` 或 class 变化后
 * 滚动条宽度保持不变，偶发重排时正好处于悬停就一直停在 6px，于是不悬停也看到滚动条。
 *
 * WKWebView 实测（/tmp 下 swift 小程序，offsetWidth - clientWidth）：切 class 后宽度
 * 始终是 0；把元素 `overflow-y` 临时改成 hidden 再还原，WebKit 会重建滚动条，宽度
 * 立刻按当前样式变成 6 / 0，scrollTop 保持不变。所以这里只在鼠标进出这些容器时
 * 「踢」一下，CSS 规则不动、Windows 不安装。
 */

export const HOVER_SCROLL_SELECTOR = ".sd-hover-scroll, .sd-sidebar-thread-scroll";

/** 让 WebKit 按当前样式（含 :hover）重建该元素的滚动条，不改变滚动位置。 */
export function refreshScrollbar(el: HTMLElement): void {
  const prev = el.style.overflowY;
  el.style.overflowY = "hidden";
  void el.offsetWidth;
  el.style.overflowY = prev;
}

function scrollerOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(HOVER_SCROLL_SELECTOR) : null;
}

/** 安装文档级委托监听；返回卸载函数。调用方负责只在 macOS 上调用。 */
export function installMacScrollbarHover(doc: Document = document): () => void {
  const onOver = (event: MouseEvent) => {
    const el = scrollerOf(event.target);
    // 从容器内部子元素之间移动不算进入。
    if (el && !el.contains(event.relatedTarget as Node | null)) refreshScrollbar(el);
  };
  const onOut = (event: MouseEvent) => {
    const el = scrollerOf(event.target);
    if (el && !el.contains(event.relatedTarget as Node | null)) refreshScrollbar(el);
  };
  doc.addEventListener("mouseover", onOver, true);
  doc.addEventListener("mouseout", onOut, true);
  return () => {
    doc.removeEventListener("mouseover", onOver, true);
    doc.removeEventListener("mouseout", onOut, true);
  };
}
