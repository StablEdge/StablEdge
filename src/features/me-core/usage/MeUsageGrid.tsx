import type { MouseEvent, PointerEvent } from "react";
import { ME_USAGE_LEVEL_CLASS, usageLevel, type MeUsageCell, type MeUsageDay } from "./meUsageDays";

const DAY_ATTR = "data-usage-day";

export interface MeUsageGridMetrics {
  size: number;
  gap: number;
  radius: number;
}

/**
 * 热力图格子：一列一周、一行一天。悬停用事件委托，只认有数据的格子；
 * 保留期外的日子和留空位置是透明的，也不弹提示。
 * 给了 `onSelect` 时点一格就选中那天（全年弹层里换表格），选中的格子一直带描边。
 */
export function MeUsageGrid({
  columns,
  cuts,
  metrics,
  activeKey,
  selectedKey = null,
  onHover,
  onSelect,
  testId,
}: {
  columns: readonly MeUsageCell[][];
  cuts: readonly number[];
  metrics: MeUsageGridMetrics;
  activeKey: string | null;
  selectedKey?: string | null;
  onHover: (day: MeUsageDay | null, cell: HTMLElement | null) => void;
  onSelect?: (day: MeUsageDay) => void;
  testId?: string;
}) {
  const { size, gap, radius } = metrics;
  const lookup = new Map<string, MeUsageDay>();
  for (const column of columns) for (const cell of column) if (cell) lookup.set(cell.key, cell);

  const onPointerOver = (event: PointerEvent<HTMLDivElement>) => {
    // 指针落在格子之间的缝里（目标是网格本身）时保持上一格的提示，免得划过时一闪一闪。
    if (event.target === event.currentTarget) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>(`[${DAY_ATTR}]`);
    const day = target ? lookup.get(target.getAttribute(DAY_ATTR) ?? "") : undefined;
    onHover(day ?? null, day && target ? target : null);
  };
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>(`[${DAY_ATTR}]`);
    const day = target ? lookup.get(target.getAttribute(DAY_ATTR) ?? "") : undefined;
    if (day && onSelect) onSelect(day);
  };

  return (
    <div
      className={`grid w-fit grid-flow-col ${onSelect ? "cursor-pointer" : ""}`}
      style={{
        gridTemplateRows: `repeat(7, ${size}px)`,
        gridAutoColumns: `${size}px`,
        gap: `${gap}px`,
      }}
      onPointerOver={onPointerOver}
      onPointerLeave={() => onHover(null, null)}
      onClick={onSelect ? onClick : undefined}
      data-testid={testId}
      aria-hidden
    >
      {columns.flatMap((column, col) =>
        column.map((cell, row) => {
          const style = { borderRadius: `${radius}px` };
          if (!cell || cell.outside) {
            return <span key={`${col}-${row}`} className="block" style={style} />;
          }
          const level = usageLevel(cell.tokens, cuts);
          const marked = cell.key === activeKey || cell.key === selectedKey;
          const active = marked ? "outline outline-[1.5px] outline-fg" : "";
          return (
            <span
              key={cell.key}
              className={`block ${ME_USAGE_LEVEL_CLASS[level]} ${active}`}
              style={style}
              {...{ [DAY_ATTR]: cell.key }}
            />
          );
        }),
      )}
    </div>
  );
}
