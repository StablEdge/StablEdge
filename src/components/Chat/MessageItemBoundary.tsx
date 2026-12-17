import type { ReactElement, ReactNode } from "react";
import { tNs } from "../../i18n/t";
import { RegionErrorBoundary } from "../../app/shell/RegionErrorBoundary";
import { ERROR_REGION, type ErrorRegion } from "../../app/shell/regionErrorConstants";

/** 单条消息 / 单张卡片降级后的测试锚点。 */
export const MESSAGE_ITEM_ERROR_TEST_ID = "message-item-render-error";

const ITEM_ERROR_KEY = {
  message: "message.renderError.itemUnavailable",
  card: "message.renderError.cardUnavailable",
} as const;

type ItemKind = keyof typeof ITEM_ERROR_KEY;

const REGION_OF: Record<ItemKind, ErrorRegion> = {
  message: ERROR_REGION.MESSAGE_ITEM,
  card: ERROR_REGION.TOOL_CARD,
};

function ItemErrorLine({ kind, onRetry }: { kind: ItemKind; onRetry: () => void }) {
  return (
    <div
      role="alert"
      data-testid={MESSAGE_ITEM_ERROR_TEST_ID}
      className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-caption text-fg-muted"
    >
      <span className="min-w-0 flex-1">{tNs("chat", ITEM_ERROR_KEY[kind])}</span>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 text-fg-secondary transition-colors hover:text-fg"
      >
        {tNs("chat", "message.renderError.retry")}
      </button>
    </div>
  );
}

/**
 * 单条消息 / 单张工具卡片的错误边界（前端空值审查 A3）：后台推来的数据缺字段时，
 * 只把出错的那一条换成一行「此条消息无法显示」，同一对话里其他消息照常显示。
 *
 * `resetKey` 变化时自动重试一次：流式期间调用方传恒定值（避免逐帧重试刷日志），
 * 流结束后改传最终数据，再渲一次。
 */
export function MessageItemBoundary({
  kind = "message",
  resetKey,
  children,
}: {
  kind?: ItemKind;
  resetKey?: unknown;
  children: ReactNode;
}) {
  return (
    <RegionErrorBoundary
      region={REGION_OF[kind]}
      resetKeys={[resetKey]}
      fallback={({ reset }) => <ItemErrorLine kind={kind} onRetry={reset} />}
    >
      {children}
    </RegionErrorBoundary>
  );
}

/**
 * 一轮里的工具卡片列表，每张各自一道边界（A3）：工具输入 / 输出缺字段时只坏这一张，
 * `resetKey`（调用方传本轮的工具调用）变了就自动重试。没有卡片时不渲染。
 */
export function ToolCardBoundaries({
  cards,
  resetKey,
}: {
  cards: ReactElement[];
  resetKey: unknown;
}) {
  if (cards.length === 0) return null;
  return (
    <div className="mt-2 space-y-1.5">
      {cards.map((card) => (
        <MessageItemBoundary key={card.key} kind="card" resetKey={resetKey}>
          {card}
        </MessageItemBoundary>
      ))}
    </div>
  );
}
