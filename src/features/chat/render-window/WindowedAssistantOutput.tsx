import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AssistantOutputBlock } from "../../../components/Chat/MessageRenderBlocks";
import { usePartRenderWindow } from "./usePartRenderWindow";
import { splitMarkdownRenderRows } from "./markdownRows";
import { useOnFindHit } from "../../conversation-find/useFindRevealHit";

const MARKDOWN_WINDOW_OPTIONS = { threshold: 4, initial: 4, batch: 3 } as const;

/** 流式中的长正文按 Markdown 行开窗渲染；历史输出整体解析一次。 */
export function WindowedAssistantOutput({
  rowKey,
  content,
  streaming,
  segmentId,
}: {
  rowKey: string;
  content: string;
  streaming: boolean;
  segmentId?: string;
}) {
  const { t } = useTranslation("chat");
  const rows = useMemo(() => splitMarkdownRenderRows(content), [content]);
  const window = usePartRenderWindow(
    `markdown-${rowKey}`,
    rows.length,
    streaming,
    MARKDOWN_WINDOW_OPTIONS,
  );
  // 查找命中本段：关键词可能在开窗裁掉的前几行里，先全部放回。
  useOnFindHit(window.hasEarlier ? [segmentId] : [], window.showAll);
  if (!window.hasEarlier && !streaming) {
    // 历史输出整体交给一次 Markdown 解析，避免分行切断列表 / 引用等跨段结构。
    return <AssistantOutputBlock content={content} streaming={false} segmentId={segmentId} />;
  }
  const visibleRows = rows.slice(window.start);
  return (
    <div ref={window.rootRef} className="space-y-2">
      {window.hasEarlier && (
        <button
          ref={window.sentinelRef}
          type="button"
          onClick={window.loadEarlier}
          className="text-caption text-fg-muted hover:text-fg-secondary rounded-md px-3 py-1 transition-colors"
        >
          {t("message.loadEarlier")}
        </button>
      )}
      {visibleRows.map((row, index) => (
        <AssistantOutputBlock
          key={`${rowKey}-${window.start + index}`}
          content={row}
          streaming={streaming && index === visibleRows.length - 1}
          segmentId={segmentId}
        />
      ))}
    </div>
  );
}
