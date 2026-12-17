/**
 * 对话视图宿主节点（reverse portal）。
 *
 * 每个对话视图经 `createPortal` 渲染进一个按 key 常驻的 `<div style="display:contents">`；
 * 栏只提供一个槽位，把属于自己的宿主节点摆进来。对话换栏 = 宿主节点换父节点，React 树
 * 不变，视图不重挂：流式、草稿、引用、组件 state 都还在。
 *
 * 换父节点在支持 `Element.moveBefore` 的环境里是原子移动（焦点、选区、滚动位置、输入法
 * 组合都不丢）；不支持时退回 `insertBefore`，由这里先快照、移动后还原滚动位置 / 焦点 / 选区。
 */
import { CHAT_SCROLL_ROOT_ATTR } from "../system-turn/constants";

export const THREAD_HOST_ATTR = "data-chat-thread-host";
const SCROLL_ROOT_SELECTOR = `[${CHAT_SCROLL_ROOT_ATTR}]`;
const DISPLAY_CONTENTS = "contents";

interface HostSnapshot {
  scrolls: Array<[HTMLElement, number, number]>;
  focus: HTMLElement | null;
  range: Range | null;
}

type MovableParent = Node & {
  moveBefore?: (node: Node, child: Node | null) => void;
};

function snapshot(host: HTMLElement): HostSnapshot {
  const scrolls = [...host.querySelectorAll<HTMLElement>(SCROLL_ROOT_SELECTOR)].map(
    (el): [HTMLElement, number, number] => [el, el.scrollTop, el.scrollLeft],
  );
  const active = document.activeElement;
  const focus = active instanceof HTMLElement && host.contains(active) ? active : null;
  const selection = document.getSelection();
  const range =
    selection && selection.rangeCount > 0 && host.contains(selection.getRangeAt(0).startContainer)
      ? selection.getRangeAt(0).cloneRange()
      : null;
  return { scrolls, focus, range };
}

function restore(saved: HostSnapshot) {
  for (const [el, top, left] of saved.scrolls) {
    if (el.scrollTop !== top) el.scrollTop = top;
    if (el.scrollLeft !== left) el.scrollLeft = left;
  }
  if (saved.focus?.isConnected && document.activeElement !== saved.focus) {
    saved.focus.focus({ preventScroll: true });
  }
  if (saved.range?.startContainer.isConnected) {
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(saved.range);
  }
}

export class ThreadHostRegistry {
  private hosts = new Map<string, HTMLElement>();
  /** 宿主进停车位（离开所有槽位）那一刻的快照，下次摆进槽位时还原。 */
  private parked = new Map<HTMLElement, HostSnapshot>();
  private parking: HTMLElement | null = null;

  hostFor(key: string): HTMLElement {
    let host = this.hosts.get(key);
    if (!host) {
      host = document.createElement("div");
      host.style.display = DISPLAY_CONTENTS;
      host.setAttribute(THREAD_HOST_ATTR, key);
      this.hosts.set(key, host);
    }
    return host;
  }

  /** 丢掉不再挂载的宿主节点（其上的 portal 已随 React 卸载清空）。 */
  retain(keys: ReadonlySet<string>) {
    for (const [key, host] of this.hosts) {
      if (keys.has(key)) continue;
      this.hosts.delete(key);
      this.parked.delete(host);
      host.remove();
    }
  }

  setParking(element: HTMLElement | null) {
    this.parking = element;
  }

  /** 槽位卸载（栏关闭 / 栏重排）时，把宿主节点先挪到停车位，免得随槽位一起被摘下。 */
  park(host: HTMLElement) {
    if (!this.parking) return;
    this.parked.set(host, snapshot(host));
    moveInto(this.parking, host, null);
  }

  /** 按顺序把宿主摆进槽位；槽位里不属于这里的子节点不动。 */
  place(slot: HTMLElement, keys: readonly string[]) {
    let cursor: ChildNode | null = slot.firstChild;
    for (const key of keys) {
      const host = this.hostFor(key);
      if (host === cursor) {
        cursor = host.nextSibling;
        continue;
      }
      const saved = this.parked.get(host) ?? snapshot(host);
      this.parked.delete(host);
      moveInto(slot, host, cursor);
      restore(saved);
    }
  }
}

function moveInto(parent: HTMLElement, host: HTMLElement, before: ChildNode | null) {
  const movable = parent as MovableParent;
  if (host.isConnected && parent.isConnected && typeof movable.moveBefore === "function") {
    try {
      movable.moveBefore(host, before);
      return;
    } catch {
      // 跨文档或不满足 moveBefore 前提时退回普通插入，状态由快照还原。
    }
  }
  parent.insertBefore(host, before);
}
