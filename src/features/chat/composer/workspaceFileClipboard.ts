/**
 * 文件工作区（文件树）里「复制 / 剪切」的条目粘进输入框时落成附件 chip。
 *
 * 文件树的复制原本只记在树自己的状态里，系统剪贴板不变，输入框粘贴拿到的是剪贴板里
 * 残留的文本（常是之前「复制路径」留下的绝对路径）。这里复制时把路径列表写进系统剪贴板，
 * 并记住这次写入的文本；粘贴时 text/plain 与记下的完全一致才还原成附件——用户之后又从
 * 别处复制了别的内容，就按普通文本粘贴，不会误把旧的树选择当附件。
 */
import { logger } from "../../../platform/log";

const PATH_SEPARATOR = "\n";
const CRLF = /\r\n/g;

let lastCopy: { text: string; paths: string[] } | null = null;

function normalize(text: string): string {
  // Windows 剪贴板会把 \n 存成 \r\n，读回来时统一。
  return text.replace(CRLF, PATH_SEPARATOR);
}

/** 文件树复制 / 剪切：记住这批路径，并把路径文本写入系统剪贴板（粘到其它应用里是路径）。 */
export async function rememberWorkspaceFileCopy(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const text = paths.join(PATH_SEPARATOR);
  lastCopy = { text, paths: [...paths] };
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 写入失败时系统剪贴板里不是这段文本，记录作废，避免误匹配旧内容。
    lastCopy = null;
    logger.error("Failed to write workspace file copy to clipboard");
  }
}

/** 「复制路径」等明确要文本的操作：之后粘贴应得到文本，不再还原成附件。 */
export function forgetWorkspaceFileCopy(): void {
  lastCopy = null;
}

/** 粘贴的文本正是上次文件树复制写入的内容时返回那批路径，否则 null。 */
export function matchWorkspaceFileCopy(text: string | null | undefined): string[] | null {
  if (!lastCopy || !text) return null;
  return normalize(text) === lastCopy.text ? [...lastCopy.paths] : null;
}
