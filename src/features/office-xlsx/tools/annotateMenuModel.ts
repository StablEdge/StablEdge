/**
 * 右键菜单里的选区引用五项（批 1 选区工具栏的右键入口，单格也能用）：复制引用 / 引用到对话 /
 * 标注 / 标注并引用到对话 / 标注并新建对话，顺序同浮条。除复制引用外，其余四项文案取共用件的
 * EDITOR_QUOTE_TO_CHAT_LABEL_KEY / EDITOR_ANNOTATE_ACTION_LABEL_KEY，与浮条按钮同一份；
 * 点了交给宿主（XlsxToolsContext.annotate）。
 * 编辑视图接在批 3 菜单末尾，旧网格和只读视图单独成一个菜单。
 */
import {
  EDITOR_ANNOTATE_ACTION,
  EDITOR_ANNOTATE_ACTION_LABEL_KEY,
  EDITOR_QUOTE_TO_CHAT_LABEL_KEY,
} from "../../editor/selection-toolbar";
import { item } from "./contextMenuModel";
import {
  XLSX_MENU_DIVIDER,
  type XlsxAnnotateCommand,
  type XlsxMenuEntry,
  type XlsxMenuItem,
} from "./toolTypes";

const run = (command: XlsxAnnotateCommand) => ({ type: "annotate" as const, command });

/**
 * 没有对话分屏时「引用到对话」「标注并引用到对话」置灰（浮条里是不显示；菜单留着位置，
 * 免得各项跳动）。
 */
export function annotateMenuItems(canQuote: boolean): XlsxMenuItem[] {
  return [
    item(
      "copyRef",
      "copyRef",
      { key: "office.xlsxTools.menu.copyRef" },
      { action: run("copyRef") },
    ),
    item(
      "quoteToChat",
      "quoteToChat",
      { key: EDITOR_QUOTE_TO_CHAT_LABEL_KEY },
      { action: run("quote"), disabled: !canQuote },
    ),
    item(
      "annotate",
      "annotate",
      { key: EDITOR_ANNOTATE_ACTION_LABEL_KEY[EDITOR_ANNOTATE_ACTION.ANNOTATE] },
      { action: run("annotate") },
    ),
    item(
      "annotateToChat",
      "annotateToChat",
      { key: EDITOR_ANNOTATE_ACTION_LABEL_KEY[EDITOR_ANNOTATE_ACTION.TO_CHAT] },
      { action: run("toChat"), disabled: !canQuote },
    ),
    item(
      "annotateNewChat",
      "annotateNewChat",
      { key: EDITOR_ANNOTATE_ACTION_LABEL_KEY[EDITOR_ANNOTATE_ACTION.NEW_CHAT] },
      { action: run("newChat") },
    ),
  ];
}

/** 接在已有菜单后面，中间一条分隔线。 */
export function withAnnotateItems(entries: XlsxMenuEntry[], canQuote: boolean): XlsxMenuEntry[] {
  return [...entries, XLSX_MENU_DIVIDER, ...annotateMenuItems(canQuote)];
}
