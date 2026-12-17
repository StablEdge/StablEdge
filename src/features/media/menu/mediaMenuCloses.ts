/**
 * 查看器里的菜单项归类：哪些把焦点或内容带到别处（成功后关闭查看器），哪些留在预览里。
 *
 * 关闭：打开方式各项（应用内编辑器、插件编辑器、系统默认、已记住的程序、选择其他应用、
 * 浏览器、外部编辑器）、在文件夹中显示、添加到输入框。
 * 保留：编辑图片（进入查看器内的编辑态）、另存为、复制图片、复制路径、「设为默认」勾选。
 */
import type { OpenMenuEntry } from "../../../components/Chat/chatCards/openMenuTypes";
import {
  OPEN_ENTRY_ID,
  choiceOfEntryId,
} from "../../../components/Chat/chatCards/openMenuDefaults";
import { isPluginChoice } from "../../open-with/openWithTypes";
import { MEDIA_MENU_ID } from "./buildMediaMenuItems";

export function mediaMenuEntryClosesViewer(entry: Pick<OpenMenuEntry, "id">): boolean {
  const { id } = entry;
  if (id === MEDIA_MENU_ID.ADD_TO_COMPOSER || id === OPEN_ENTRY_ID.OTHER_APP) return true;
  // 应用内 / 系统 / 浏览器 / 在文件夹中显示 / 已记住的程序 / 外部编辑器。
  if (choiceOfEntryId(id) !== null) return true;
  return isPluginChoice(id);
}
