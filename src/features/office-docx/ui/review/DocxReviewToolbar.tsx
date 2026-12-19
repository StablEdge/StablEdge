import { useState, type ReactNode, type RefObject } from "react";
import { CheckCheck, CircleX, Redo2, Undo2 } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import type { DocxRevision } from "../../../../generated/commands";
import { localizeShortcutText } from "../../../../i18n/modKey";
import { isMacOS } from "../../../../platform/os";
import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import { ActionButton } from "../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../shared/ui/actionButtonConstants";
import { Switch } from "../../../../shared/ui/Switch";
import { ResponsiveToolbar, ToolbarLabel } from "../../../../shared/ui/toolbar";
import { useChatStore } from "../../../../stores/chatStore";
import { usePendingEditTarget } from "../../../editor/pending-edits/usePendingEditTarget";
import { DOCX_REVIEW_VIEW, type DocxReviewView } from "../../constants";
import { DOCX_FULL_EDIT_POLICY } from "../../model/docxProtection";
import type { DocxReviewEditing } from "./docxReviewContext";
import { DocxNewCommentButton } from "./DocxNewCommentButton";
import { DocxProtectionBadge } from "./DocxProtectionBadge";
import { DocxRevisionAuthorField } from "./DocxRevisionAuthorField";
import { DocxRevisionNavigator } from "./DocxRevisionNavigator";
import { DOCX_REVIEW_NOTICE_TONE, type DocxReviewNotice } from "./useDocxReviewActions";

const ICON_SIZE = 14;
const BULK_KIND = { ACCEPT: "acceptAll", REJECT: "rejectAll" } as const;
type BulkKind = (typeof BULK_KIND)[keyof typeof BULK_KIND];

/** 统一撤销栈的按钮入口（useDocxHistory 提供）。 */
export interface DocxHistoryControls {
  canUndo: boolean;
  canRedo: boolean;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
}

interface DocxReviewToolbarProps {
  path: string;
  view: DocxReviewView;
  revisions: readonly DocxRevision[];
  editing: DocxReviewEditing;
  onRevisionModeChange: (next: boolean) => void;
  defaultAuthor: string;
  onAuthorChange: (name: string) => void;
  notice: DocxReviewNotice | null;
  /** 跨段选区的拦截提示（选区层画）：有就占用右侧提示位，盖过 notice。 */
  selectionNotice?: ReactNode;
  scrollRootRef: RefObject<HTMLElement | null>;
  /**
   * 不传则不显示撤销 / 重做按钮；传了就一直显示，没有可撤 / 可重做的时候置灰。
   * 用户 11-18 定：这两个按钮和 PPT 编辑器一致用置灰，是 ActionButton「不可用就不渲染」约定的例外。
   */
  history?: DocxHistoryControls;
}

/**
 * 审阅工具栏：撤销 / 重做、修订模式开关、修订人、上一条 / 下一条与接受 / 拒绝、全部接受 / 拒绝（要确认）、新建批注。
 * 接受 / 拒绝 / 批注立即写入文件（先自动保存未保存的文字修改），结果在右侧提示。
 * 文档开了编辑保护时：显示「文档受保护」提示，保护不允许的入口置灰或不显示（策略见 docxProtection）。
 * 容器是 ResponsiveToolbar：窄了按钮（ActionButton）和修订模式开关的文字收起，只留图标 / 开关。
 */
export function DocxReviewToolbar({
  path,
  view,
  revisions,
  editing,
  onRevisionModeChange,
  defaultAuthor,
  onAuthorChange,
  notice,
  selectionNotice,
  scrollRootRef,
  history,
}: DocxReviewToolbarProps) {
  const { t } = useTranslation("editor");
  const [bulk, setBulk] = useState<BulkKind | null>(null);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const pending = usePendingEditTarget(path, activeThreadId);
  const hasRevisions = revisions.length > 0;
  const policy = editing.policy ?? DOCX_FULL_EDIT_POLICY;

  const toolbar = (
    <ResponsiveToolbar className="shrink-0 gap-2 border-b border-line bg-surface-elevated px-3 py-1.5">
      {history ? (
        <>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.GHOST}
            disabled={editing.busy || !history.canUndo}
            title={localizeShortcutText(t("office.docx.history.undoTitle"))}
            icon={<Undo2 size={ICON_SIZE} aria-hidden />}
            onClick={() => void history.undo()}
          >
            {t("office.docx.history.undo")}
          </ActionButton>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.GHOST}
            disabled={editing.busy || !history.canRedo}
            title={t(
              isMacOS() ? "office.docx.history.redoTitleMac" : "office.docx.history.redoTitle",
            )}
            icon={<Redo2 size={ICON_SIZE} aria-hidden />}
            onClick={() => void history.redo()}
          >
            {t("office.docx.history.redo")}
          </ActionButton>
        </>
      ) : null}
      <label
        title={t("office.docx.review.revisionMode")}
        className="flex items-center gap-1.5 text-caption text-fg-secondary"
      >
        <Switch
          size="sm"
          checked={editing.revisionMode}
          disabled={policy.forceTracked || !policy.editText}
          ariaLabel={t("office.docx.review.revisionMode")}
          onChange={onRevisionModeChange}
        />
        <ToolbarLabel>{t("office.docx.review.revisionMode")}</ToolbarLabel>
      </label>
      <DocxRevisionAuthorField
        author={editing.author}
        defaultAuthor={defaultAuthor}
        onChange={onAuthorChange}
      />
      <DocxRevisionNavigator
        revisions={revisions}
        editing={editing}
        scrollRootRef={scrollRootRef}
      />
      {hasRevisions ? (
        <>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.GHOST}
            disabled={editing.busy || !policy.decideRevisions}
            icon={<CheckCheck size={ICON_SIZE} aria-hidden />}
            onClick={() => setBulk(BULK_KIND.ACCEPT)}
          >
            {t("office.docx.review.acceptAll")}
          </ActionButton>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.GHOST}
            disabled={editing.busy || !policy.decideRevisions}
            icon={<CircleX size={ICON_SIZE} aria-hidden />}
            onClick={() => setBulk(BULK_KIND.REJECT)}
          >
            {t("office.docx.review.rejectAll")}
          </ActionButton>
        </>
      ) : null}
      {view === DOCX_REVIEW_VIEW.ORIGINAL || !policy.comment ? null : (
        <DocxNewCommentButton editing={editing} />
      )}
      <DocxProtectionBadge mode={policy.mode} copy={editing.protectedCopy} />
      <div className="min-w-0 flex-1" />
      {pending.change ? (
        <span className="text-micro text-warning" title={t("office.docx.review.agentConflictHint")}>
          {t("office.docx.review.agentConflict")}
        </span>
      ) : null}
      {selectionNotice ? (
        selectionNotice
      ) : notice ? (
        <span
          role={notice.tone === DOCX_REVIEW_NOTICE_TONE.ERROR ? "alert" : "status"}
          title={notice.text}
          className={`max-w-96 truncate text-micro ${
            notice.tone === DOCX_REVIEW_NOTICE_TONE.ERROR ? "text-warning" : "text-fg-muted"
          }`}
        >
          {notice.text}
        </span>
      ) : null}
    </ResponsiveToolbar>
  );
  // 确认框不放进工具条：它的按钮不跟着工具条收成只显示图标。
  return (
    <>
      {toolbar}
      {bulk ? (
        <ConfirmModal
          title={
            bulk === BULK_KIND.ACCEPT
              ? t("office.docx.review.acceptAllTitle")
              : t("office.docx.review.rejectAllTitle")
          }
          message={t("office.docx.review.bulkMessage", { count: revisions.length })}
          confirmLabel={
            bulk === BULK_KIND.ACCEPT
              ? t("office.docx.review.acceptAll")
              : t("office.docx.review.rejectAll")
          }
          onCancel={() => setBulk(null)}
          onConfirm={() => {
            const kind = bulk;
            setBulk(null);
            void editing.run({ kind });
          }}
        />
      ) : null}
    </>
  );
}
