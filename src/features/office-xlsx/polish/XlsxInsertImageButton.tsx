/**
 * 工具栏「插入图片」（定版 Q1）：variant=button 是窄工具栏上的图标按钮，variant=menuItem 挂在批 3「插入」下拉里
 * 插入行列之后。menuItem 点击先调 onDone 关菜单再弹文件框（文件框不挂在菜单 DOM 上，见 pickImageFile）。
 * 只读时两种都置灰并带说明。执行和提示内容见 insertImageFlow.ts；失败提示走全局提醒条。
 */
import { ImagePlus } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { EDIT_MENU_ICON_SIZE } from "../../../shared/ui/editMenu";
import { contextMenuItemClass } from "../../../shared/ui/overlay";
import { useSystemReminderStore } from "../../system-reminders";
import type { XlsxToolbarCtx } from "../tools/toolTypes";
import { TOOLBAR_BUTTON_CLASS } from "../tools/toolbarStyles";
import { pickImageFile, type XlsxInsertImageOutcome } from "./insertImageFlow";

export const XLSX_INSERT_IMAGE_TEST_ID = "xlsx-polish-insert-image";
const NOTICE_ID = "xlsx-polish-insert-image";
const NOTICE_MS = 6000;
const TOOLBAR_ICON_SIZE = 14;

export type XlsxInsertImageButtonProps = {
  ctx: XlsxToolbarCtx;
  variant: "button" | "menuItem";
  /** menuItem：批 3 关菜单。 */
  onDone?: () => void;
  /** 选好文件后执行插入（useXlsxPolishGridProps 按当前网格和缩放给）。 */
  onInsert: (file: File) => Promise<XlsxInsertImageOutcome>;
};

export function XlsxInsertImageButton({
  ctx,
  variant,
  onDone,
  onInsert,
}: XlsxInsertImageButtonProps) {
  const { t } = useTranslation("editor");
  const label = t("office.xlsxPolish.image.insert");
  const title = ctx.readOnly ? t("office.xlsxPolish.image.readOnly") : label;
  const run = () => {
    onDone?.();
    if (ctx.readOnly) return;
    pickImageFile((file) => {
      void onInsert(file).then((outcome) => {
        if (outcome.ok || !outcome.notice) return;
        useSystemReminderStore.getState().upsert({
          id: NOTICE_ID,
          tone: "warning",
          title: t("office.xlsxPolish.image.errorTitle"),
          message: t(outcome.notice.key, outcome.notice.params),
          autoDismissMs: NOTICE_MS,
        });
      });
    });
  };
  const common = {
    type: "button" as const,
    title,
    disabled: ctx.readOnly,
    "data-testid": XLSX_INSERT_IMAGE_TEST_ID,
    onMouseDown: (event: { preventDefault(): void }) => event.preventDefault(),
    onClick: run,
  };
  if (variant === "menuItem") {
    return (
      <button {...common} role="menuitem" className={`${contextMenuItemClass()} justify-between`}>
        <span className="flex items-center gap-2">
          <span className="inline-flex w-[15px] justify-center">
            <ImagePlus size={EDIT_MENU_ICON_SIZE} />
          </span>
          {label}
        </span>
      </button>
    );
  }
  return (
    <button {...common} aria-label={label} className={TOOLBAR_BUTTON_CLASS}>
      <ImagePlus size={TOOLBAR_ICON_SIZE} />
    </button>
  );
}
