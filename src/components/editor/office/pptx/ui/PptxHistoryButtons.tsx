import { Redo2, Undo2 } from "../../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { localizeShortcutText } from "../../../../../i18n/modKey";
import { isMacOS } from "../../../../../platform/os";
import type { PptxHistoryControls } from "../history/usePptxHistory";
import { NavButton } from "./OfficeRibbon";

const ICON_SIZE = 14;

/**
 * 工具栏最前面的撤销 / 重做按钮，后面带一条分隔线。没有可撤 / 可重做的时候置灰。
 * 提示文案和 Word 编辑器共用同一组（快捷键相同）。
 */
export function PptxHistoryButtons({ history }: { history: PptxHistoryControls }) {
  const { t } = useTranslation("editor");
  return (
    <>
      <NavButton
        onClick={() => void history.undo()}
        disabled={!history.canUndo || history.busy}
        title={localizeShortcutText(t("office.docx.history.undoTitle"))}
      >
        <Undo2 size={ICON_SIZE} aria-hidden />
      </NavButton>
      <NavButton
        onClick={() => void history.redo()}
        disabled={!history.canRedo || history.busy}
        title={t(isMacOS() ? "office.docx.history.redoTitleMac" : "office.docx.history.redoTitle")}
      >
        <Redo2 size={ICON_SIZE} aria-hidden />
      </NavButton>
      <div className="mx-1 h-5 w-px bg-line" />
    </>
  );
}
