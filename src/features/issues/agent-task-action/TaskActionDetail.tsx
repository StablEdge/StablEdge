/**
 * 「处理同事任务」确认卡的正文：来自谁、截止、理由 / 留言、交给谁，以及接受后的执行方式。
 *
 * 执行方式是宿主按派发关系现算的（`exec_preview`），这里只读展示，卡上不能改，Agent 也改不了；
 * 「自动模式下会接收」标签只是说明，仍要本人点确认。标题、来自谁是别人写的原文，React 按纯文本渲染。
 * 待确认时验收留言由编辑框显示（`skip` 指定要跳过的字段）。
 */
import { useTranslation } from "react-i18next";
import { TASK_ACTION, type TaskActionSpec } from "../../../entities/chat/taskActionConfirmKind";
import { formatDateTime, getLocale } from "../../../i18n";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { ISSUE_DETAIL_TIME_OPTIONS } from "../constants";
import {
  detailRows,
  execKeys,
  TASK_ACTION_I18N,
  TASK_ACTION_TEST_ID,
  toThreadKey,
} from "./taskActionCardModel";

const MUTED_TEXT_CLASS = "text-caption text-fg-muted";
const VALUE_CLASS = "min-w-0 whitespace-pre-wrap break-words text-fg-secondary";

export function TaskActionDetail({ spec, skip }: { spec: TaskActionSpec; skip?: string }) {
  const { t } = useTranslation("chat");
  const due = spec.dueAt ? formatDateTime(spec.dueAt, getLocale(), ISSUE_DETAIL_TIME_OPTIONS) : "";
  const rows = detailRows(spec, due, skip);
  const target = toThreadKey(spec);
  const exec = execKeys(spec);
  return (
    <div className="flex flex-col gap-2">
      <dl
        className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption"
        data-testid={TASK_ACTION_TEST_ID.detail}
      >
        {rows.map((row) => (
          <div key={row.labelKey} className="contents">
            <dt className={MUTED_TEXT_CLASS}>{t(row.labelKey)}</dt>
            <dd className={VALUE_CLASS}>{row.value}</dd>
          </div>
        ))}
        {target && (
          <div className="contents">
            <dt className={MUTED_TEXT_CLASS}>{t(`${TASK_ACTION_I18N}.field.toThread`)}</dt>
            <dd className={VALUE_CLASS}>{t(target)}</dd>
          </div>
        )}
        {exec && (
          <div className="contents" data-testid={TASK_ACTION_TEST_ID.exec}>
            <dt className={MUTED_TEXT_CLASS}>{t(`${TASK_ACTION_I18N}.field.exec`)}</dt>
            <dd className={`${VALUE_CLASS} flex flex-wrap items-center gap-1.5`}>
              <span>{t(exec.mode)}</span>
              <span className={MUTED_TEXT_CLASS}>
                {t(`${TASK_ACTION_I18N}.execBasis`, { reason: t(exec.reason) })}
              </span>
            </dd>
          </div>
        )}
      </dl>
      {spec.action === TASK_ACTION.ACCEPT && spec.wouldAccept && (
        <div>
          <ToneTag tone="info" title={t(`${TASK_ACTION_I18N}.wouldAcceptHint`)}>
            {t(`${TASK_ACTION_I18N}.wouldAccept`)}
          </ToneTag>
        </div>
      )}
    </div>
  );
}
