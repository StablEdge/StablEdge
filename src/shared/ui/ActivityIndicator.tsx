import { RingSpinner } from "./RingSpinner";

const INDICATOR_SIZE_PX = 14;
const INDICATOR_BOX_CLASS = "relative inline-flex shrink-0 items-center justify-center";
const DOT_CLASS = "h-1.5 w-1.5 shrink-0 rounded-full";
const UNREAD_DOT_CLASS = `${DOT_CLASS} bg-brand-500`;
const INTERRUPTED_DOT_CLASS = `${DOT_CLASS} bg-danger`;
/** 方格被撑高时圆环须上下左右居中而非贴顶，否则会与居中的圆点错位。 */
const RING_POSITION_CLASS = "absolute inset-0 m-auto";

export interface ActivityIndicatorProps {
  running: boolean;
  unread: boolean;
  /** 对话里有等用户处理的卡片（提问 / 账号密钥 / 工具审批）。 */
  attention?: boolean;
  /** 上一轮意外中断（断流、宿主 / sidecar 中途退出、报错终止），用户还没打开看。 */
  interrupted?: boolean;
  runningLabel?: string;
  attentionLabel?: string;
  interruptedLabel?: string;
  className?: string;
}

/**
 * 侧栏行尾的状态位，优先级：需要处理（红色转圈）> 运行中（灰色转圈）> 意外中断（红点）> 未读（蓝点）。
 * 圆环一层、圆点一层：圆环取需要处理 / 运行中里优先的一个，圆点取中断 / 未读里优先的一个，
 * 两层可以叠（圆环套着圆点）。无论哪种状态都占同一个方格，不同行之间的指示列对齐。
 */
export function ActivityIndicator({
  running,
  unread,
  attention = false,
  interrupted = false,
  runningLabel,
  attentionLabel,
  interruptedLabel,
  className = "",
}: ActivityIndicatorProps) {
  if (!attention && !running && !interrupted && !unread) return null;
  const ring = attention ? "attention" : running ? "running" : null;
  const dot = interrupted ? "interrupted" : unread ? "unread" : null;
  const title = attention
    ? attentionLabel
    : running
      ? runningLabel
      : interrupted
        ? interruptedLabel
        : undefined;
  return (
    <span
      data-testid="activity-indicator"
      data-state={ring ?? dot ?? undefined}
      data-attention={attention || undefined}
      data-running={running || undefined}
      data-interrupted={interrupted || undefined}
      data-unread={unread || undefined}
      title={title}
      className={`${INDICATOR_BOX_CLASS} ${className}`}
      style={{ width: INDICATOR_SIZE_PX, height: INDICATOR_SIZE_PX }}
    >
      {ring === "attention" && (
        <RingSpinner
          size={INDICATOR_SIZE_PX}
          label={attentionLabel}
          className={`${RING_POSITION_CLASS} text-danger`}
        />
      )}
      {ring === "running" && (
        // RING_POSITION_CLASS 含 m-auto：圆环在方格里居中而不是贴顶。macOS WKWebView 上项目抽屉标题行里
        // 这个方格会被撑高（与右侧「+」按钮同高），贴顶的圆环就比居中的蓝点高约 2pt。
        <RingSpinner
          size={INDICATOR_SIZE_PX}
          label={runningLabel}
          className={`${RING_POSITION_CLASS} text-fg-muted`}
        />
      )}
      {dot === "interrupted" &&
        (ring === null && interruptedLabel ? (
          <span role="img" aria-label={interruptedLabel} className={INTERRUPTED_DOT_CLASS} />
        ) : (
          <span aria-hidden="true" className={INTERRUPTED_DOT_CLASS} />
        ))}
      {dot === "unread" && <span aria-hidden="true" className={UNREAD_DOT_CLASS} />}
    </span>
  );
}
