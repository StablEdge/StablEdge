/**
 * 定时任务的悬停浮层：几行「键 值」（时间 / 距现在 / 时区 / 去处 / 权限），或一段说明加列表。
 * 确认卡时间行、硬例外提示、停靠条泡泡行共用。原生 title 不能排版，所以用可交互浮层；
 * 浮层文字同时写进触发元素的 `aria-description`，读屏和测试不依赖浮层展开。
 */
import { cloneElement, useState, type ReactElement, type ReactNode } from "react";
import { PopoverShell } from "../../shared/ui/overlay/PopoverShell";
import {
  SCHEDULE_TIP_CLASS,
  SCHEDULE_TIP_KEY_CLASS,
  SCHEDULE_TIP_LEAVE_DELAY_S,
  SCHEDULE_TIP_ROW_CLASS,
} from "./scheduleCardStyles";

export interface ScheduleTipRow {
  /** 行名；同一组的后续行可留空（「接下来」下面的第 2、3 次）。 */
  label: string;
  value: string;
}

export interface ScheduleHoverTipProps {
  rows?: ScheduleTipRow[];
  /** 键值行以外的内容（硬例外列表）。 */
  extra?: ReactNode;
  /** 写进 `aria-description` 的纯文本；不给就用 rows 拼。 */
  description?: string;
  testId: string;
  placement?: "top" | "bottom" | "topLeft" | "bottomLeft";
  children: ReactElement<{ "aria-description"?: string }>;
}

export function tipRowsText(rows: readonly ScheduleTipRow[]): string {
  return rows.map((row) => (row.label ? `${row.label} ${row.value}` : row.value)).join("\n");
}

export function ScheduleHoverTip({
  rows = [],
  extra,
  description,
  testId,
  placement = "bottomLeft",
  children,
}: ScheduleHoverTipProps) {
  const [open, setOpen] = useState(false);
  const content = (
    <div className={SCHEDULE_TIP_CLASS} data-testid={testId}>
      {rows.map((row, index) => (
        <div key={`${row.label}-${index}`} className={SCHEDULE_TIP_ROW_CLASS}>
          <span className={SCHEDULE_TIP_KEY_CLASS}>{row.label}</span>
          <span>{row.value}</span>
        </div>
      ))}
      {extra}
    </div>
  );
  return (
    <PopoverShell
      within="panel"
      open={open}
      onOpenChange={setOpen}
      trigger={["hover", "focus"]}
      placement={placement}
      mouseLeaveDelay={SCHEDULE_TIP_LEAVE_DELAY_S}
      content={content}
    >
      {cloneElement(children, { "aria-description": description ?? tipRowsText(rows) })}
    </PopoverShell>
  );
}
