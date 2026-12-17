import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../stores/chatStore";
import { useContextUsage, type UsageTone } from "../../features/chat/usage/useContextUsage";
import {
  ContextUsagePanel,
  type CompactAvailability,
} from "../../features/chat/usage/ContextUsagePanel";
import {
  compactThreadContext,
  threadHasCompactableTurns,
} from "../../features/chat/usage/compactContext";
import { useBackgroundCompactStore } from "../../features/background-compact/backgroundCompactStore";
import { PopoverShell } from "../../shared/ui/overlay/PopoverShell";

/**
 * 上下文用量环：post 按钮旁常驻的小圆环，展示「当前上下文占用 / 模型最大窗口」。
 *
 * - 读数口径见 `useContextUsage`：provider 真实 usage 归一而来，不是本地字符估算。
 * - 接近占满时变色提醒（>=75% 琥珀、>=90% 红），呼应自动压缩临界。
 * - 环上两道刻度：后台整理软线与自动压缩硬线（见 `compactThresholds`，Lite / Complex 不同）。
 * - 悬停展开详情面板，底部可主动压缩；面板是可交互的 Popover，不是只读 Tooltip。
 */
const RADIUS = 7;
const STROKE = 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const SIZE = (RADIUS + STROKE) * 2;
const CENTER = SIZE / 2;
/** 刻度线从环内沿到环外，横跨整个描边。 */
const TICK_INNER = RADIUS - STROKE;
const TICK_OUTER = RADIUS + STROKE;
const TICK_WIDTH = 1;

const TICK_STROKE = {
  soft: "stroke-fg-subtle",
  hard: "stroke-fg-muted",
} as const;

/** 环已经旋转 -90°，比例 0 在 12 点方向、顺时针增长。 */
function tickPoints(ratio: number) {
  const angle = 2 * Math.PI * ratio;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x1: CENTER + TICK_INNER * cos,
    y1: CENTER + TICK_INNER * sin,
    x2: CENTER + TICK_OUTER * cos,
    y2: CENTER + TICK_OUTER * sin,
  };
}
/** 鼠标从环移到面板要经过箭头间隙，留一点离开延迟免得面板闪退。 */
const POPOVER_LEAVE_DELAY_S = 0.2;

const TONE_STROKE: Record<UsageTone, string> = {
  normal: "stroke-brand",
  warn: "stroke-warning",
  danger: "stroke-danger",
};

export function UsageRing({ threadId }: { threadId?: string | null }) {
  const { t } = useTranslation("chat");
  const view = useContextUsage(threadId);
  const [open, setOpen] = useState(false);
  const streaming = useChatStore((s) => Boolean(threadId && s.streamingByThread[threadId]));
  const compactable = useChatStore((s) =>
    threadId ? threadHasCompactableTurns(s, threadId) : false,
  );
  // 后台压缩在途（含上一轮移交、待送达的）：再点一次只会被后端忽略，先禁用并说明。
  const compacting = useBackgroundCompactStore((s) => Boolean(threadId && s.byThread[threadId]));
  const compact: CompactAvailability = streaming
    ? "streaming"
    : compacting
      ? "background"
      : compactable && threadId
        ? "ready"
        : "nothing";

  const onCompact = () => {
    if (!threadId || compact !== "ready") return;
    setOpen(false);
    compactThreadContext(threadId);
  };

  return (
    <PopoverShell
      within="panel"
      open={open}
      onOpenChange={setOpen}
      placement="topRight"
      mouseLeaveDelay={POPOVER_LEAVE_DELAY_S}
      content={<ContextUsagePanel view={view} compact={compact} onCompact={onCompact} />}
    >
      <span
        className="flex h-6 w-6 shrink-0 cursor-pointer select-none items-center justify-center"
        aria-label={t("usage.ariaPercent", { percent: view.percent })}
      >
        <svg width={SIZE} height={SIZE} className="-rotate-90">
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
            className="stroke-line"
          />
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - view.ratio)}
            className={TONE_STROKE[view.tone]}
          />
          {(Object.keys(TICK_STROKE) as (keyof typeof TICK_STROKE)[]).map((kind) => (
            <line
              key={kind}
              data-testid="usage-ring-tick"
              data-kind={kind}
              data-ratio={view.thresholds[kind]}
              {...tickPoints(view.thresholds[kind])}
              strokeWidth={TICK_WIDTH}
              className={TICK_STROKE[kind]}
            />
          ))}
        </svg>
      </span>
    </PopoverShell>
  );
}
