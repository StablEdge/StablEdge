/** 单个项目分区最小高度；空间不足时文件区纵向滚动。 */
export const COMPOSITE_SECTION_MIN_HEIGHT = 140;

/** 容器尚未测量时的初始分区高度。 */
export const COMPOSITE_SECTION_DEFAULT_HEIGHT = 260;

/** 计算上下相邻分区拖拽后的高度；保持总高度不变且两区都不小于最小高度。 */
export function resizeSectionPair(
  topStart: number,
  bottomStart: number,
  deltaY: number,
): [number, number] {
  const pairTotal = topStart + bottomStart;
  const nextTop = Math.min(
    pairTotal - COMPOSITE_SECTION_MIN_HEIGHT,
    Math.max(COMPOSITE_SECTION_MIN_HEIGHT, topStart + deltaY),
  );
  return [nextTop, pairTotal - nextTop];
}

/**
 * 把项目分区高度拟合到当前文件工作区高度：
 * - 空间足够时严格填满容器，并尽量保持用户拖拽形成的比例；
 * - 任一区不低于最小高度；
 * - 空间不足以容纳全部最小高度时返回全最小值，由外层纵向滚动。
 */
export function fitSectionHeights(
  memberIds: string[],
  current: Record<string, number>,
  availableHeight: number,
): Record<string, number> {
  if (memberIds.length === 0 || availableHeight <= 0) return {};
  const minimumTotal = memberIds.length * COMPOSITE_SECTION_MIN_HEIGHT;
  if (availableHeight <= minimumTotal) {
    return Object.fromEntries(memberIds.map((id) => [id, COMPOSITE_SECTION_MIN_HEIGHT]));
  }

  const source = memberIds.map((id) => current[id] ?? COMPOSITE_SECTION_DEFAULT_HEIGHT);
  const sourceTotal = source.reduce((sum, value) => sum + value, 0);
  const result = memberIds.map((id, index) => ({
    id,
    height: (source[index] / sourceTotal) * availableHeight,
    fixed: false,
  }));

  // 迭代钳制低于最小值的分区，再把剩余高度按原始权重分给其它分区。
  while (true) {
    const newlyFixed = result.filter(
      (item) => !item.fixed && item.height < COMPOSITE_SECTION_MIN_HEIGHT,
    );
    if (newlyFixed.length === 0) break;
    for (const item of newlyFixed) {
      item.height = COMPOSITE_SECTION_MIN_HEIGHT;
      item.fixed = true;
    }
    const fixedTotal = result
      .filter((item) => item.fixed)
      .reduce((sum, item) => sum + item.height, 0);
    const flexible = result.filter((item) => !item.fixed);
    const flexibleWeight = flexible.reduce(
      (sum, item) => sum + source[memberIds.indexOf(item.id)],
      0,
    );
    for (const item of flexible) {
      const weight = source[memberIds.indexOf(item.id)];
      item.height = ((availableHeight - fixedTotal) * weight) / flexibleWeight;
    }
  }

  // 浮点误差统一补到最后一项，确保总高度严格等于容器高度。
  const total = result.reduce((sum, item) => sum + item.height, 0);
  result[result.length - 1].height += availableHeight - total;
  return Object.fromEntries(result.map((item) => [item.id, item.height]));
}
