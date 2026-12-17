/**
 * 列表顶部增删轮次时保持视点不动：前插更早历史、渲染窗口裁掉或放回顶部轮次。
 *
 * 用 React 官方为"聊天线程滚动"给出的方式：`getSnapshotBeforeUpdate` 在 DOM 变更前记下
 * 视口内第一个可见轮次相对滚动容器的位置，`componentDidUpdate` 里按它的实际位移修正
 * scrollTop。锚定可见轮次而不是旧首轮：裁剪时旧首轮已被移除，而可见轮次在增删前后都在。
 * 按实际位移而非 scrollHeight 差修正，浏览器原生 scroll anchoring 已经补过的场景
 * 位移为 0、不会重复补偿；scrollTop 为 0 时原生锚定不生效（规范如此）则由这里补上。
 */
import { Component, type ReactNode } from "react";
import { chatTrace } from "./trace";

interface Props {
  /** 当前首轮 id（页首半轮已被 usePagedTurns 去掉，首轮总是 user 领起、id 跨页稳定）。 */
  firstRoundId: string | null;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  contentWrapRef: React.RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

interface Snapshot {
  roundId: string;
  top: number;
}

function roundElement(content: HTMLElement, roundId: string): HTMLElement | null {
  for (const row of content.querySelectorAll<HTMLElement>("[data-round-id]")) {
    if (row.dataset.roundId === roundId) return row;
  }
  return null;
}

/** 底边越过视口顶边的第一个轮次。 */
function firstVisibleRound(
  content: HTMLElement,
  viewportTop: number,
): { element: HTMLElement; top: number } | null {
  for (const row of content.querySelectorAll<HTMLElement>("[data-round-id]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > viewportTop) return { element: row, top: rect.top };
  }
  return null;
}

export class PrependScrollAnchor extends Component<Props> {
  getSnapshotBeforeUpdate(prevProps: Props): Snapshot | null {
    const { firstRoundId, scrollContainerRef, contentWrapRef } = this.props;
    if (!prevProps.firstRoundId || prevProps.firstRoundId === firstRoundId) return null;
    const container = scrollContainerRef.current;
    const content = contentWrapRef.current;
    if (!container || !content) return null;
    const viewportTop = container.getBoundingClientRect().top;
    const visible = firstVisibleRound(content, viewportTop);
    const roundId = visible?.element.dataset.roundId;
    if (!visible || !roundId) return null;
    return { roundId, top: visible.top - viewportTop };
  }

  componentDidUpdate(_prevProps: Props, _prevState: unknown, snapshot: Snapshot | null) {
    if (!snapshot) return;
    const container = this.props.scrollContainerRef.current;
    const content = this.props.contentWrapRef.current;
    if (!container || !content) return;
    const element = roundElement(content, snapshot.roundId);
    if (!element) return;
    const top = element.getBoundingClientRect().top - container.getBoundingClientRect().top;
    const delta = top - snapshot.top;
    if (Math.abs(delta) < 1) return;
    const before = container.scrollTop;
    container.scrollTop += delta;
    chatTrace("prepend.compensate", {
      roundId: snapshot.roundId,
      delta: Math.round(delta),
      before: Math.round(before),
      after: Math.round(container.scrollTop),
    });
  }

  render() {
    return this.props.children;
  }
}
