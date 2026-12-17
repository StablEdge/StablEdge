/**
 * 「重锚中」标记：从 blur 到 focus 回来的这段时间为 true。
 *
 * 重锚本身已在 window 捕获阶段拦下目标元素的焦点事件；这个标记给那些不看 DOM 焦点事件、
 * 但可能在这段时间里做「失焦即收起」判定的逻辑（如岛的自动收起）再兜一层。
 */
let reanchoring = false;

export function isImeReanchoring(): boolean {
  return reanchoring;
}

export function setImeReanchoring(next: boolean): void {
  reanchoring = next;
}
