import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueHistoryEntry, IssueRecord } from "../../generated/commands";
import { formatDateTime, getLocale } from "../../i18n";
import { ISSUE_I18N_NS } from "./constants";
import { localizeReasonCodes } from "./colleague/cancelReason";
import { colleagueHistorySentence } from "./colleague/historySentence";
import { historyActor } from "./detail/detailLogic";
import {
  TIMELINE_ANCHOR_CLASS,
  TIMELINE_DOT_CLASS,
  TIMELINE_DOT_TONE_CLASS,
  TIMELINE_ITEM_CLASS,
  TIMELINE_ITEM_TEXT_CLASS,
  TIMELINE_KEY,
  TIMELINE_LINE_CLASS,
  TIMELINE_LINK_CLASS,
  TIMELINE_NOTE_CLASS,
  TIMELINE_NOTE_FOLDED_CLASS,
  TIMELINE_PROCESS_DOT_CLASS,
  TIMELINE_PROCESS_LINE_CLASS,
  TIMELINE_PROCESS_TEXT_CLASS,
  TIMELINE_RAIL_CLASS,
  TIMELINE_TEST_ID,
} from "./detail/timelineConstants";
import { entryTone, isFoldable, isOwnEntry, isProcessEntry } from "./detail/timelineLogic";
import { hasOutcomeHead, HISTORY_TEXT_JOINER, historyTextParts } from "./historyText";
import { REVOKED_HISTORY_TEXT_KEY, revokedHistoryHidesText } from "./revokedHistory";

export interface IssueHistoryListProps {
  /** 要画的条目（调用方已按模式筛好、截好条数），新的在前。 */
  history: readonly IssueHistoryEntry[];
  /** 所属任务；派给同事的历史按它的映射取显示名（Q275）。 */
  issue?: IssueRecord;
  /** 派任务已被撤回：标题、正文类条目只显示占位（见 `revokedHistory`）。 */
  revoked?: boolean;
  /** 从派出记录点进来时要定位的那条：高亮、展开、滚到眼前。 */
  anchorId?: string | null;
  /** 同一条再点一次定位时加一，重新滚过去。 */
  anchorSeq?: number;
}

function Dot({ entry }: { entry: IssueHistoryEntry }) {
  if (isProcessEntry(entry)) return <span aria-hidden className={TIMELINE_PROCESS_DOT_CLASS} />;
  const fill = isOwnEntry(entry) ? "solid" : "hollow";
  const tone = TIMELINE_DOT_TONE_CLASS[fill][entryTone(entry)];
  return <span aria-hidden className={`${TIMELINE_DOT_CLASS} ${tone}`} />;
}

function Note({ text, open, onToggle }: { text: string; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const foldable = isFoldable(text);
  return (
    <p className={`${TIMELINE_NOTE_CLASS} ${foldable && !open ? TIMELINE_NOTE_FOLDED_CLASS : ""}`}>
      {text}
      {foldable && (
        <>
          {" "}
          <button type="button" className={TIMELINE_LINK_CLASS} onClick={onToggle}>
            {t(open ? TIMELINE_KEY.collapse : TIMELINE_KEY.expand)}
          </button>
        </>
      )}
    </p>
  );
}

/**
 * 详情里的时间线（待办历史 F2，界面稿 3）：每条「谁 做了什么」+ 时间，正文另起一段。
 * 结束类把 outcome 换成结果名接在种类后面（「结束 · 已完成」），备注算正文。宿主和外部平台写的
 * 条目不写「谁」。状态类节点按结果着色，自己做的实心、别人做的空心；过程记录字更小更淡。
 */
export function IssueHistoryList({
  history,
  issue,
  revoked = false,
  anchorId = null,
  anchorSeq = 0,
}: IssueHistoryListProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const locale = getLocale();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const anchorRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (anchorId === null) return;
    setOpened((prev) => new Set(prev).add(anchorId));
    anchorRef.current?.scrollIntoView?.({ block: "center" });
  }, [anchorId, anchorSeq]);
  const toggle = (id: string) =>
    setOpened((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <ol data-testid="issue-history">
      {history.map((entry) => {
        const sentence = colleagueHistorySentence(entry, issue);
        const reason = sentence?.reasonKey ? t(sentence.reasonKey) : undefined;
        const hidden = revoked && revokedHistoryHidesText(entry);
        const parts =
          sentence || hidden
            ? []
            : historyTextParts(entry, (outcome) => t(`issues.outcome.${outcome}`)).map((part) =>
                localizeReasonCodes(entry.kind, part, t),
              );
        // 结果名跟在种类后面，其余算正文。
        const head = parts[0];
        const tag = head !== undefined && hasOutcomeHead(entry) ? head : null;
        const body = tag === null ? parts : parts.slice(1);
        if (hidden) body.push(t(REVOKED_HISTORY_TEXT_KEY));
        const kind = sentence
          ? t(sentence.key, { name: sentence.name, reason })
          : t(`issues.history.${entry.kind}`, { defaultValue: entry.kind });
        const actor = historyActor(entry.actor, issue);
        const who = actor === null ? "" : "key" in actor ? t(actor.key) : actor.name;
        const anchored = entry.id === anchorId;
        const process = isProcessEntry(entry);
        const textClass = process ? TIMELINE_PROCESS_TEXT_CLASS : TIMELINE_ITEM_TEXT_CLASS;
        return (
          <li
            key={entry.id}
            ref={anchored ? anchorRef : undefined}
            data-testid={anchored ? TIMELINE_TEST_ID.anchor : undefined}
            className={`${TIMELINE_ITEM_CLASS} ${textClass} ${anchored ? TIMELINE_ANCHOR_CLASS : ""}`}
          >
            <Dot entry={entry} />
            <span aria-hidden className={TIMELINE_RAIL_CLASS} />
            <div className={process ? TIMELINE_PROCESS_LINE_CLASS : TIMELINE_LINE_CLASS}>
              {who && <b className="font-medium text-fg">{who} </b>}
              <span>{tag === null ? kind : `${kind}${HISTORY_TEXT_JOINER}${tag}`}</span>
            </div>
            <time className="tabular-nums text-fg-subtle">{formatDateTime(entry.at, locale)}</time>
            {body.length > 0 && (
              <Note
                text={body.join(HISTORY_TEXT_JOINER)}
                open={opened.has(entry.id)}
                onToggle={() => toggle(entry.id)}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}
