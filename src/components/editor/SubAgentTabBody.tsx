/**
 * 子代理标签主体（P5）：实时渲染隐藏子线程的执行实况。
 *
 * 数据从 `useChatStore.segmentsByThread["subagent-" + workerId]` 取流——
 * streamSubagent.ts 按 worker_id 实时写入该键，store 驱动渲染天然实时；
 * 历史会话（重启后 / 未在内存）未加载时走 `loadMessages` 从隐藏线程落库
 * 数据补水。渲染复用 `buildRenderTurns + MessageBubble` 只读列表，不新建
 * 平行渲染体系（沿 P3 压缩卡片先例）。
 *
 * 挂载期间占用这条子线程的全量段；关闭后子代理已结束的内容会被释放。重新打开时这里
 * 没有「加载更早」，所以从库里整条读回（全量水合），读失败才退回只加载尾页。
 */
import { useEffect, useMemo, useRef } from "react";
import { Bot } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../stores/chatStore";
import { buildRenderTurns } from "../../stores/renderTurns";
import { subagentThreadId } from "../../entities/chat/types";
import type { SubAgentEditorTab } from "../../stores/editorTabs";
import { MessageBubble } from "../Chat/MessageBubble";
import { useThreadHistoryHold, useThreadOnScreenWatch } from "../../features/chat/keep-alive";

export function SubAgentTabBody({ tab }: { tab: SubAgentEditorTab }) {
  const { t } = useTranslation("editor");
  const subTid = subagentThreadId(tab.workerId);
  useThreadHistoryHold(subTid);
  useThreadOnScreenWatch(subTid);
  const segments = useChatStore(
    (s) => s.segmentsByThread[subTid] ?? s.renderPagesByThread[subTid]?.segments,
  );
  const hasFullSegments = useChatStore((s) => Boolean(s.segmentsByThread[subTid]));
  const loadMessages = useChatStore((s) => s.loadMessages);
  const ensureThreadHydrated = useChatStore((s) => s.ensureThreadHydrated);
  const scrollRef = useRef<HTMLDivElement>(null);

  // 内存无该子线程全量段（历史会话 / 重启后 / 已释放）时从落库数据整条读回；流式期间
  // streamSubagent 已写 store，不会走到这里。
  useEffect(() => {
    if (hasFullSegments) return;
    ensureThreadHydrated(subTid).catch(() => loadMessages(subTid));
  }, [hasFullSegments, subTid, ensureThreadHydrated, loadMessages]);

  const turns = useMemo(() => buildRenderTurns(segments ?? []), [segments]);

  // 实况跟随：新内容到达时滚到底部（live 查看语义）。
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [segments]);

  return (
    <div ref={scrollRef} className="sd-pane-scroll h-full overflow-y-auto px-3 py-2">
      {turns.length === 0 ? (
        <div className="h-full flex flex-col items-center justify-center gap-1 text-fg-muted">
          <Bot size={20} />
          <span className="text-body">{t("subagent.waiting")}</span>
        </div>
      ) : (
        <div className="space-y-3">
          {turns.map((turn) => (
            <MessageBubble key={turn.turnId} turn={turn} />
          ))}
        </div>
      )}
    </div>
  );
}
