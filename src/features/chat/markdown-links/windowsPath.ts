/**
 * Windows 文件路径的正则，由 `constants.ts` 的共享字符类拼成。
 *
 * - {@link WINDOWS_FILE_RE}：右键菜单在光标所在文本里找路径用，含 UNC，末段贪婪（行为保持原样）。
 * - {@link BARE_DRIVE_PATH_RE}：正文渲染成链接用，只认盘符路径，目录段与末段都非贪婪，
 *   且结尾必须落在边界上，「D:\a\b.md 和 c.txt」只取 `D:\a\b.md`。
 *
 * 正文不认 UNC（`\\server\share\…`）：渲染成链接前会自动 `fs_stat`，对 UNC 路径 Windows 会
 * 去连远程 SMB 并可能带出 NTLM 凭据；另外 `\\` 在 Markdown 里本是转义写法。行内代码里
 * 显式写出的 UNC 路径仍由 `localPathRef` 识别，不受影响。
 */
import {
  PATH_END_BOUNDARY_SOURCE,
  PATH_LINE_SUFFIX_SOURCE,
  WINDOWS_DRIVE_HEAD_SOURCE,
  WINDOWS_FILE_EXT_SOURCE,
  WINDOWS_PATH_CHAR_SOURCE,
  WINDOWS_UNC_HEAD_SOURCE,
} from "./constants";

const DIR_SEGMENT = String.raw`${WINDOWS_PATH_CHAR_SOURCE}+\\`;

/** 正文里的裸 Windows 文件地址（盘符或 UNC），以扩展名收口；带 `g`，用前重置 `lastIndex`。 */
export const WINDOWS_FILE_RE = new RegExp(
  `(?:${WINDOWS_DRIVE_HEAD_SOURCE}|${WINDOWS_UNC_HEAD_SOURCE})(?:${DIR_SEGMENT})*` +
    `${WINDOWS_PATH_CHAR_SOURCE}*${WINDOWS_FILE_EXT_SOURCE}`,
  "g",
);

/** 正文裸盘符路径（锚定开头）：`[1]` 为路径本身，`[2]` 为可选的 `:行[:列]` 后缀。 */
export const BARE_DRIVE_PATH_RE = new RegExp(
  `^(${WINDOWS_DRIVE_HEAD_SOURCE}(?:${DIR_SEGMENT})*?` +
    `${WINDOWS_PATH_CHAR_SOURCE}*?${WINDOWS_FILE_EXT_SOURCE})` +
    `(${PATH_LINE_SUFFIX_SOURCE})${PATH_END_BOUNDARY_SOURCE}`,
);
