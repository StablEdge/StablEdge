/**
 * 外部审批详情左栏（S09）：标题、字段表、外部原文。标题和原文都按纯文本显示（不渲染 Markdown
 * 和链接），原文整块放进不可信样式（Q4-A）。平台审批记录 0.4.6 不做（§3.1 H5）。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ExtItemDetail } from "../../../generated/commands";
import { formatDateTime, getLocale } from "../../../i18n";
import { UntrustedBlock } from "../../../shared/ui/UntrustedBlock";
import { formatDueAbsolute } from "../assignee/dueFormat";
import { ISSUE_I18N_NS } from "../constants";
import { sourceI18nId } from "../platformSource";

const K = "issues.ext.detail";
const LABEL_CLASS = "w-20 shrink-0 text-fg-muted";
const MONO_CLASS = "font-mono text-fg-secondary";
const RECEIVED_FORMAT: Intl.DateTimeFormatOptions = {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-3 text-caption">
      <span className={LABEL_CLASS}>{label}</span>
      <span className="min-w-0 break-words text-fg">{children}</span>
    </div>
  );
}

export function ExtItemContent({ detail }: { detail: ExtItemDetail }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const locale = getLocale();
  const ref = detail.displayRef?.trim() || detail.externalId;
  return (
    <div className="min-w-0 space-y-4 p-5" data-testid="ext-item-content">
      <h3 className="truncate text-subtitle font-semibold text-fg" title={detail.title}>
        {detail.title}
      </h3>
      <div className="space-y-2">
        <Field label={t(`${K}.field.platform`)}>
          {t(`issues.intake.source.${sourceI18nId(detail.source)}`)}
        </Field>
        {detail.from && <Field label={t(`${K}.field.from`)}>{detail.from}</Field>}
        {detail.dueAt !== null && detail.dueAt !== undefined && (
          <Field label={t(`${K}.field.due`)}>
            {formatDueAbsolute(detail.dueAt, Date.now(), locale)}
          </Field>
        )}
        {detail.rawStatus && (
          <Field label={t(`${K}.field.rawStatus`)}>
            <span className={MONO_CLASS}>{detail.rawStatus}</span>
            <span className="ml-1 text-fg-subtle">{t(`${K}.rawStatusHint`)}</span>
          </Field>
        )}
        <Field label={t(`${K}.field.externalId`)}>
          <span className={MONO_CLASS}>{ref}</span>
        </Field>
        <Field label={t(`${K}.field.receivedAt`)}>
          {formatDateTime(detail.receivedAt, locale, RECEIVED_FORMAT)}
        </Field>
      </div>
      {detail.body?.trim() && (
        <UntrustedBlock head={t("issues.ext.untrusted.head")}>{detail.body}</UntrustedBlock>
      )}
    </div>
  );
}
