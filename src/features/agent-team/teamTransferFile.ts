/**
 * 导入导出的文件读写：选路径走 `platform/dialog`，读写走宿主 `fs_read_text_head` / `fs_write_text`，
 * 与对话导出 Markdown、图表导出 CSV 同一条链路，不新增命令。
 */
import { CMD } from "../../platform/commands";
import { pickFilePath, pickSaveFilePath } from "../../platform/dialog";
import { invokeCmd } from "../../platform/invoke";
import {
  parseTransferText,
  serializeTransfer,
  TeamTransferError,
  TRANSFER_ERROR_KEY,
  type TeamTransferFile,
} from "./teamTransferFormat";

export const TRANSFER_FILE_EXTENSION = "json";
/** 角色 / 团队文件最多读这么多；更大的不像导出文件，直接拒绝，不整读进内存。 */
export const TRANSFER_READ_MAX_BYTES = 1024 * 1024;
const UNSAFE_FILE_CHARS: ReadonlySet<string> = new Set(Array.from('\\/:*?"<>|'));
const FIRST_PRINTABLE_CODE = 0x20;

/** 另存为的默认文件名：`<名称>.<role|team>.json`，去掉文件名里不能用的字符。 */
export function transferFileName(name: string, kind: TeamTransferFile["kind"]): string {
  const safe =
    Array.from(name, (char) =>
      UNSAFE_FILE_CHARS.has(char) || char.charCodeAt(0) < FIRST_PRINTABLE_CODE ? "_" : char,
    )
      .join("")
      .trim() || kind;
  return `${safe}.${kind}.${TRANSFER_FILE_EXTENSION}`;
}

function filters(label: string) {
  return [{ name: label, extensions: [TRANSFER_FILE_EXTENSION] }];
}

/** 返回是否写出了文件；用户取消另存为时为 false。 */
export async function saveTransferFile(
  file: TeamTransferFile,
  name: string,
  dialog: { title: string; filterLabel: string },
): Promise<boolean> {
  const path = await pickSaveFilePath({
    title: dialog.title,
    defaultPath: transferFileName(name, file.kind),
    filters: filters(dialog.filterLabel),
  });
  if (!path) return false;
  await invokeCmd(CMD.FS_WRITE_TEXT, { path, content: serializeTransfer(file) });
  return true;
}

/** 选一个文件读进来并校验；用户取消时为 `null`，文件不对时抛 `TeamTransferError`。 */
export async function pickTransferFile(dialog: {
  title: string;
  filterLabel: string;
}): Promise<TeamTransferFile | null> {
  const path = await pickFilePath({ title: dialog.title, filters: filters(dialog.filterLabel) });
  if (!path) return null;
  const head = await invokeCmd(CMD.FS_READ_TEXT_HEAD, {
    path,
    maxBytes: TRANSFER_READ_MAX_BYTES,
  });
  if (head.truncated) throw new TeamTransferError(TRANSFER_ERROR_KEY.FILE_TOO_LARGE);
  return parseTransferText(head.text);
}
