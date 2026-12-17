/**
 * 执行日志列表（Flow 域共享展示件）：时间戳 + 节点 + 消息，按追加顺序排列，
 * error / warn 着色。任务域运行面板与视频创作域底部面板共用同一套渲染，
 * 避免两边各写一份对不上的日志样式。
 *
 * 空态文案由调用方传入——两个场景域用的 i18n namespace 不同，组件本身不认
 * 场景语义。
 */
import { useEffect, useRef } from "react";
import { formatDate, getLocale } from "../../../i18n";
import type { ExecutionLogEntry } from "../../../types/workflow";

export function ExecutionLogList({
  logs,
  emptyLabel,
  autoScroll = true,
}: {
  logs: ExecutionLogEntry[];
  emptyLabel: string;
  /** 追加新行时自动滚到底（面板可见时才有意义）。 */
  autoScroll?: boolean;
}) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (autoScroll) endRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [autoScroll, logs.length]);

  if (logs.length === 0) {
    return <p className="py-2 text-fg-subtle">{emptyLabel}</p>;
  }

  return (
    <div className="space-y-0.5">
      {logs.map((entry, index) => (
        <div key={index} className="flex gap-2">
          <span className="w-16 shrink-0 tabular-nums text-fg-subtle">
            {formatDate(new Date(entry.timestamp), getLocale(), { timeStyle: "medium" })}
          </span>
          <span className="w-20 shrink-0 truncate text-fg-muted">{entry.nodeId}</span>
          <span
            className={
              entry.level === "error"
                ? "text-danger"
                : entry.level === "warn"
                  ? "text-warning"
                  : "text-fg-muted"
            }
          >
            {entry.message}
          </span>
        </div>
      ))}
      <div ref={endRef} />
    </div>
  );
}
