/**
 * 回写确认弹窗（Q175-D4）：显示回写到哪里、以谁的身份发，正文可改，「发送」或「不回写」。
 * 第一批每次都要本人确认，不提供「这个来源以后直接发」（第二批的扩展点）。
 *
 * 叠在任务详情弹窗上，所以不响应 Esc / 点遮罩（否则会连详情一起关掉），关闭只走「取消」。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueWritebackView } from "../../../platform/issueWritebackCommands";
import { ActionButton } from "../../../shared/ui/ActionButton";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { sourceI18nId } from "../platformSource";
import {
  WRITEBACK_BODY_ROWS,
  WRITEBACK_COUNT_CLASS,
  WRITEBACK_COUNT_OVER_CLASS,
  WRITEBACK_FIELD_LABEL_CLASS,
  WRITEBACK_FIELD_VALUE_CLASS,
  WRITEBACK_I18N_PREFIX,
  WRITEBACK_SOURCE_KEY_PREFIX,
} from "./constants";
import { useWritebackStore } from "./writebackStore";

export interface WritebackDialogProps {
  view: IssueWritebackView;
  effectId: string;
}

export function WritebackDialog({ view, effectId }: WritebackDialogProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [body, setBody] = useState(view.body ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const store = useWritebackStore.getState();
  const length = [...body.trim()].length;
  const tooLong = length > view.maxChars;
  const empty = length === 0;
  const source = view.source ? t(`${WRITEBACK_SOURCE_KEY_PREFIX}${sourceI18nId(view.source)}`) : "";

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal variant="form" dismissible={false} onClose={() => store.closeDialog()}>
      <AppModalHeader
        title={t(`${WRITEBACK_I18N_PREFIX}.dialog.title`)}
        description={t(`${WRITEBACK_I18N_PREFIX}.dialog.description`)}
      />
      <AppModalBody className="space-y-3">
        {error !== null && (
          <InlineAlert tone="danger" role="alert">
            {t(issueErrorKey(error), { detail: issueErrorDetail(error) })}
          </InlineAlert>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt className={WRITEBACK_FIELD_LABEL_CLASS}>{t(`${WRITEBACK_I18N_PREFIX}.dialog.to`)}</dt>
          <dd className={WRITEBACK_FIELD_VALUE_CLASS} data-testid="writeback-dialog-target">
            {source} · {view.target}
          </dd>
          <dt className={WRITEBACK_FIELD_LABEL_CLASS}>{t(`${WRITEBACK_I18N_PREFIX}.dialog.as`)}</dt>
          <dd className={WRITEBACK_FIELD_VALUE_CLASS}>
            {view.identity ?? t(`${WRITEBACK_I18N_PREFIX}.dialog.identityUnknown`)}
          </dd>
        </dl>
        <textarea
          className={FIELD_TEXT_INPUT_CLASS}
          rows={WRITEBACK_BODY_ROWS}
          value={body}
          aria-label={t(`${WRITEBACK_I18N_PREFIX}.dialog.body`)}
          data-testid="writeback-dialog-body"
          onChange={(event) => setBody(event.target.value)}
        />
        <p className={tooLong ? WRITEBACK_COUNT_OVER_CLASS : WRITEBACK_COUNT_CLASS}>
          {t(`${WRITEBACK_I18N_PREFIX}.dialog.count`, { count: length, max: view.maxChars })}
        </p>
      </AppModalBody>
      <AppModalFooter align="between">
        <ActionButton
          variant="danger"
          disabled={busy}
          data-testid="writeback-dialog-skip"
          onClick={() => void run(() => store.skip(effectId))}
        >
          {t(`${WRITEBACK_I18N_PREFIX}.skip`)}
        </ActionButton>
        <span className="flex items-center gap-2">
          <ActionButton variant="ghost" disabled={busy} onClick={() => store.closeDialog()}>
            {t(`${WRITEBACK_I18N_PREFIX}.dialog.later`)}
          </ActionButton>
          <ActionButton
            variant="primary"
            disabled={busy || empty || tooLong}
            data-testid="writeback-dialog-send"
            onClick={() => void run(() => store.send(effectId, body))}
          >
            {t(`${WRITEBACK_I18N_PREFIX}.send`)}
          </ActionButton>
        </span>
      </AppModalFooter>
    </AppModal>
  );
}
