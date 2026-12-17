/**
 * 功力包文件的读写：选路径走 `platform/dialog`，读写走宿主 `fs_read_text_head` / `fs_write_text`
 * （与团队导入导出同一条链路，不新增命令）。文件内容由宿主 `power_pack_export_build` 生成、
 * `power_pack_import_preview` 校验，这里只搬运文本。
 */
import { CMD } from "../../../platform/commands";
import { pickFilePath, pickSaveFilePath } from "../../../platform/dialog";
import { invokeCmd } from "../../../platform/invoke";

export const PACK_FILE_EXTENSION = "json";
/** 默认文件名的中缀：`<包名>.power-pack.json`。 */
const PACK_FILE_INFIX = "power-pack";
/** 与宿主 `IMPORT_MAX_BYTES` 同值；更大的不是功力包文件，不读进来。 */
export const PACK_FILE_READ_MAX_BYTES = 64 * 1024;
/** {@link pickPackFileText} 读到的文件超过上限。 */
export const PACK_FILE_TOO_LARGE = Symbol("pack-file-too-large");
const UNSAFE_FILE_CHARS: ReadonlySet<string> = new Set(Array.from('\\/:*?"<>|'));
const FIRST_PRINTABLE_CODE = 0x20;

export function packFileName(name: string): string {
  const safe =
    Array.from(name, (char) =>
      UNSAFE_FILE_CHARS.has(char) || char.charCodeAt(0) < FIRST_PRINTABLE_CODE ? "_" : char,
    )
      .join("")
      .trim() || PACK_FILE_INFIX;
  return `${safe}.${PACK_FILE_INFIX}.${PACK_FILE_EXTENSION}`;
}

function filters(label: string) {
  return [{ name: label, extensions: [PACK_FILE_EXTENSION] }];
}

/** 返回是否写出了文件；用户取消另存为时为 false。 */
export async function savePackFile(
  text: string,
  name: string,
  dialog: { title: string; filterLabel: string },
): Promise<boolean> {
  const path = await pickSaveFilePath({
    title: dialog.title,
    defaultPath: packFileName(name),
    filters: filters(dialog.filterLabel),
  });
  if (!path) return false;
  await invokeCmd(CMD.FS_WRITE_TEXT, { path, content: text });
  return true;
}

/** 选一个文件读出文本；取消为 null，超过上限为 {@link PACK_FILE_TOO_LARGE}。 */
export async function pickPackFileText(dialog: {
  title: string;
  filterLabel: string;
}): Promise<string | typeof PACK_FILE_TOO_LARGE | null> {
  const path = await pickFilePath({ title: dialog.title, filters: filters(dialog.filterLabel) });
  if (!path) return null;
  const head = await invokeCmd(CMD.FS_READ_TEXT_HEAD, {
    path,
    maxBytes: PACK_FILE_READ_MAX_BYTES,
  });
  return head.truncated ? PACK_FILE_TOO_LARGE : head.text;
}
