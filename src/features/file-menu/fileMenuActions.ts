/**
 * 「文件」菜单里不依赖组件状态的动作：选文件打开。
 */
import { tNs } from "../../i18n/t";
import { pickFilePath } from "../../platform/dialog";
import { logger } from "../../platform/log";
import { openFileChip } from "../chat/chips/chatChipOpeners";
import { FILE_MENU_I18N } from "./constants";

const tShell = (key: string) => tNs("shell", key);

/**
 * 弹出系统选文件框，选中后按对话里文件包裹的规则打开（编辑器能开的开成标签，其余交给系统程序）。
 * 用户取消时什么也不做，返回 `false`。
 */
export async function pickAndOpenFile(): Promise<boolean> {
  const path = await pickFilePath({ title: tShell(FILE_MENU_I18N.OPEN_FILE) }).catch(
    (error: unknown) => {
      logger.warn("[file-menu] 打开选文件框失败", error);
      return null;
    },
  );
  if (!path) return false;
  openFileChip(path);
  return true;
}
