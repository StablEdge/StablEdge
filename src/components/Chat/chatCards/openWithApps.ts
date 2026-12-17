import type { ExternalEditor } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { isBinaryDocumentExt } from "../../editor/fileTypes";
import { editorAccepts } from "../../../features/open-with/openWithCatalog";

/** 本机已装程序在一次会话内不会变，探测一次后共用；失败则下次打开菜单重试。 */
let editorsPromise: Promise<ExternalEditor[]> | null = null;

export function loadExternalEditors(): Promise<ExternalEditor[]> {
  editorsPromise ??= invokeCmd(CMD.FS_LIST_EXTERNAL_EDITORS).catch((e: unknown) => {
    editorsPromise = null;
    throw e;
  });
  return editorsPromise;
}

/** 无法打开目录的代码编辑器。 */
const FILE_ONLY_EDITORS = new Set(["notepadpp"]);

export function pathExtension(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** 二进制办公文档：代码编辑器打开只会看到乱码，内置编辑器同理，交给系统默认程序。 */
export function isBinaryDocument(path: string): boolean {
  return isBinaryDocumentExt(pathExtension(path));
}

/**
 * 某路径可用的外部程序：办公软件只保留扩展名匹配的，代码编辑器排除二进制文档；
 * 文件夹只给能打开目录的代码编辑器。
 */
export function editorsForPath(
  editors: ExternalEditor[],
  path: string,
  isDirectory: boolean,
): ExternalEditor[] {
  if (isDirectory) {
    return editors.filter((e) => e.extensions.length === 0 && !FILE_ONLY_EDITORS.has(e.id));
  }
  const ext = pathExtension(path);
  return editors.filter((e) => editorAccepts(e, ext));
}
