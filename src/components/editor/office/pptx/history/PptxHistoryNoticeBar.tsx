/**
 * 撤销 / 重做把文件写回去之后的结果提示：画布区底部正中的小浮条。
 *
 * 成功的过几秒自己消失（计时在 usePptxHistory）；失败的留着，带一个关闭按钮。
 * 挂在画布一侧那个 relative 容器里（OfficeEditorBody），不占位，画布和工具栏都不动。
 */
import { AlertTriangle, CircleCheck, X } from "../../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import {
  focusOfficeEditorHome,
  officeEditorOf,
} from "../../../../../features/office-save/officeEditorFocus";
import { PPTX_HISTORY_NOTICE_TONE, type PptxHistoryNotice } from "./pptxHistoryDeps";

export const PPTX_HISTORY_NOTICE_TESTID = "pptx-history-notice";

const ICON_SIZE = 14;
const CLOSE_ICON_SIZE = 12;

/**
 * 左边让开缩略图栏（PptxSlideRail 的 w-44）再留 16px，浮条才落在画布区正中而不是整个编辑区正中。
 * bottom-12：画布区左下角有「已选 N 个对象」小条（bottom-3，高约 22px），浮条抬到它上面，窄分栏、长句子时也不压它。
 * z-20：盖过画布和批注标记（z-10）；菜单、弹窗这些更高的浮层仍然盖得住它。
 */
const BAR_CLASS =
  "absolute bottom-12 left-48 right-4 z-20 mx-auto flex w-fit max-w-xl items-center gap-2 rounded-xl border border-line bg-surface-elevated py-1.5 pl-3 text-caption text-fg shadow-chat-pop";
const CLOSE_CLASS =
  "flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus";

interface PptxHistoryNoticeBarProps {
  notice: PptxHistoryNotice | null;
  onDismiss: () => void;
}

export function PptxHistoryNoticeBar({ notice, onDismiss }: PptxHistoryNoticeBarProps) {
  const { t } = useTranslation("editor");
  if (!notice) return null;
  const failed = notice.tone === PPTX_HISTORY_NOTICE_TONE.ERROR;
  return (
    <div
      data-testid={PPTX_HISTORY_NOTICE_TESTID}
      data-tone={notice.tone}
      role={failed ? "alert" : "status"}
      className={`${BAR_CLASS} ${failed ? "pr-2" : "pr-3"}`}
    >
      {failed ? (
        <AlertTriangle size={ICON_SIZE} className="shrink-0 text-warning" aria-hidden />
      ) : (
        <CircleCheck size={ICON_SIZE} className="shrink-0 text-success" aria-hidden />
      )}
      <span className="min-w-0 break-words">{notice.text}</span>
      {failed ? (
        <button
          type="button"
          aria-label={t("office.docx.close")}
          title={t("office.docx.close")}
          className={CLOSE_CLASS}
          onClick={(event) => {
            // 按钮跟着浮条一起消失，焦点会掉到页面上：先记下编辑器，关掉后把焦点放回画布。
            const editor = officeEditorOf(event.currentTarget);
            onDismiss();
            focusOfficeEditorHome(editor);
          }}
        >
          <X size={CLOSE_ICON_SIZE} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
