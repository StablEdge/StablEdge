/**
 * 后台子代理唤醒轮在对话里的样子：一条系统样式的提示（不是用户气泡），每个子代理一行，
 * 点开看它交回的完整结论。样式来自 `shared/ui/NoticeStrip`，与跨对话来信共用。
 * 本轮还没结束时送达的（`midRound`）样式不变，只在首行末尾标「轮中送达」。
 */
import {
  Ban,
  Check,
  Clock,
  MessageCircleQuestion,
  X,
  type LucideIcon,
} from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ChatMarkdown } from "../../components/Chat/ChatMarkdown";
import { NoticeRow, NoticeStrip } from "../../shared/ui/NoticeStrip";
import {
  parseSubagentWake,
  wakeAnswerText,
  wakeEntryKey,
  type WakeEntry,
  type WakeStatus,
} from "./subagentWakeText";

const STATUS_ICON: Record<WakeStatus, LucideIcon> = {
  done: Check,
  error: X,
  cancelled: Ban,
  timeout: Clock,
  question: MessageCircleQuestion,
};

interface WakeRowProps {
  entry: WakeEntry;
  midRound: boolean;
}

function WakeRow({ entry, midRound }: WakeRowProps) {
  const { t } = useTranslation("chat");
  const elapsed = entry.elapsed ? `· ${t("worker.bg.elapsed", { time: entry.elapsed })}` : "";
  const body = wakeAnswerText(entry.body);
  return (
    <NoticeRow
      icon={STATUS_ICON[entry.status]}
      iconClassName={entry.status === "error" ? "text-danger" : "text-info"}
      label={t(`worker.bg.${entry.terminal ? "terminalStatus" : "status"}.${entry.status}`)}
      title={entry.title}
      extra={
        elapsed || midRound ? (
          <>
            {elapsed}
            {midRound ? (
              <span data-testid="subagent-wake-midround" className="ml-1">
                · {t("systemTurn.midRound")}
              </span>
            ) : null}
          </>
        ) : undefined
      }
      expandLabel={t("worker.expandConclusion")}
      collapseLabel={t("worker.collapseConclusion")}
      body={body ? <ChatMarkdown content={body} /> : undefined}
    />
  );
}

export interface SubagentWakeNoticeProps {
  text: string;
  /** 对话内查找 / 导航的段落锚点（该系统轮的用户段 id）。 */
  segmentId?: string;
  /** 本轮还没结束时送达。 */
  midRound?: boolean;
  /** 不再画的条目（`wakeEntryKey`）：已在轮中送达过的同一提问；全部省略时整条不画。 */
  omitKeys?: ReadonlySet<string>;
}

export function SubagentWakeNotice({
  text,
  segmentId,
  midRound = false,
  omitKeys,
}: SubagentWakeNoticeProps) {
  const parsed = parseSubagentWake(text);
  if (parsed.length === 0) {
    // 解析不出条目（格式变了等）：直接渲染原文，绝不留一条空提示条（mac 分支兜底）。
    return (
      <NoticeStrip testId="subagent-wake-notice" segmentId={segmentId}>
        <div data-testid="subagent-wake-raw" className="text-caption">
          <ChatMarkdown content={text} />
        </div>
      </NoticeStrip>
    );
  }
  const entries = parsed.filter((entry) => !omitKeys?.has(wakeEntryKey(entry)));
  if (entries.length === 0) return null;
  return (
    <NoticeStrip testId="subagent-wake-notice" segmentId={segmentId}>
      {entries.map((entry, index) => (
        <WakeRow key={`${entry.title}-${index}`} entry={entry} midRound={midRound && index === 0} />
      ))}
    </NoticeStrip>
  );
}
