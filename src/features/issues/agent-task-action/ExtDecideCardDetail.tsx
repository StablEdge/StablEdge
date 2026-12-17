/**
 * 「处理外部审批」确认卡的正文：平台、决定、单子（外部原文，不可信样式）、链接，结局里再带拒绝原因。
 * 平台按来源名显示，认不出时原样显示；单子标题和发起人是外部平台写的，只当纯文本。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "../../../shared/ui/icons";
import { EXT_CARD_DECISION, type ExtDecideSpec } from "../../../entities/chat/extDecideConfirmKind";
import { formatDateTime, getLocale } from "../../../i18n";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { UntrustedBlock } from "../../../shared/ui/UntrustedBlock";
import { ISSUE_DETAIL_TIME_OPTIONS, ISSUE_I18N_NS } from "../constants";
import { openExtUrl } from "../ext/openExtUrl";
import { isKnownSource } from "../platformSource";
import { TASK_ACTION_I18N, TASK_ACTION_TEST_ID } from "./taskActionCardModel";

const I = TASK_ACTION_I18N;
const MUTED_TEXT_CLASS = "text-caption text-fg-muted";
const VALUE_CLASS = "min-w-0 whitespace-pre-wrap break-words text-fg-secondary";
const LINK_CLASS =
  "inline-flex items-center gap-1 text-caption text-info hover:underline focus-visible:outline-none focus-visible:underline";
const LINK_ICON_SIZE = 12;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className={MUTED_TEXT_CLASS}>{label}</dt>
      <dd className={VALUE_CLASS}>{children}</dd>
    </div>
  );
}

export function ExtDecideCardDetail({
  ext,
  showReason,
}: {
  ext: ExtDecideSpec;
  showReason: boolean;
}) {
  const { t } = useTranslation("chat");
  const { t: tp } = useTranslation(ISSUE_I18N_NS);
  const reject = ext.decision === EXT_CARD_DECISION.REJECT;
  const platform = isKnownSource(ext.platform)
    ? tp(`issues.intake.source.${ext.platform}`)
    : ext.platform;
  const due = ext.dueAt ? formatDateTime(ext.dueAt, getLocale(), ISSUE_DETAIL_TIME_OPTIONS) : "";
  const meta = [ext.from, due].filter(Boolean).join(" · ");
  return (
    <dl
      className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption"
      data-testid={TASK_ACTION_TEST_ID.detail}
    >
      {platform && <Row label={t(`${I}.field.platform`)}>{platform}</Row>}
      <Row label={t(`${I}.field.decision`)}>
        <ToneTag tone={reject ? "danger" : "success"}>{t(`${I}.decision.${ext.decision}`)}</ToneTag>
      </Row>
      <Row label={t(`${I}.field.item`)}>
        <UntrustedBlock head={t(`${I}.untrusted`)} testId="ext-card-untrusted">
          {ext.title}
          {meta && <span className="block text-fg-muted">{meta}</span>}
        </UntrustedBlock>
      </Row>
      {ext.url && (
        <Row label={t(`${I}.field.link`)}>
          <button type="button" className={LINK_CLASS} onClick={() => openExtUrl(ext.url)}>
            <ExternalLink size={LINK_ICON_SIZE} aria-hidden />
            {t(`${I}.openOnPlatform`)}
          </button>
        </Row>
      )}
      {showReason && reject && ext.reason && (
        <Row label={t(`${I}.field.rejectReason`)}>{ext.reason}</Row>
      )}
    </dl>
  );
}
