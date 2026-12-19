/**
 * 纯终端包比「图形包去掉 TERMINAL_DROPPED_ROOTS」多出来的东西（对齐稿 v2 §9.2、Q-296、Q-321 甲）：
 * - 纯终端宿主 /usr/bin/<包名>-host、终端版客户端 /usr/bin/<包名>-tui：这一次出包另编的（build-tui-client.mjs），
 *   出包时给的是它们在磁盘上的位置；
 * - 用户敲的命令，软链到客户端（官方版 /usr/bin/stabledge → stabledge-tui，Me /usr/bin/seme → stabledge-me-tui）；
 * - 标记文件 /usr/lib/<包名>/package-kind，内容是包的类型（deb 或 rpm），不带换行。
 * 两种改法（terminal-deb.mjs、terminal-rpm.mjs）都按这里加，加完和「该有的」逐项对。纯逻辑，不碰文件系统。
 */
import {
  HOST_PROGRAM,
  OCTAL,
  PACKAGE_KIND_FILE,
  TERMINAL_BIN_LINKS,
  TUI_PROGRAM,
} from "./package-constants.mjs";

export const PROGRAM_MODE = 0o755;
export const DATA_MODE = 0o644;
export const LINK_MODE = 0o777;

/** 出包时另给的两个程序：包里的路径 → 出包参数里的名字（--host、--tui）。 */
export const ADDED_PROGRAMS = { [HOST_PROGRAM]: "host", [TUI_PROGRAM]: "tui" };

export class TerminalStageError extends Error {
  constructor(message) {
    super(message);
    this.name = "TerminalStageError";
  }
}

/**
 * 这种包（kind）要加的条目：[{ path, type: "file" | "link", mode, source?, content?, link? }]。
 * programs 是 { 包里的路径: 磁盘上的文件 }，必须正好是 ADDED_PROGRAMS 那两个。
 */
export function terminalAdditions(kind, programs) {
  const wanted = Object.keys(ADDED_PROGRAMS);
  const given = Object.keys(programs);
  const missing = wanted.filter((program) => !programs[program]);
  const extra = given.filter((program) => !wanted.includes(program));
  if (missing.length > 0 || extra.length > 0) {
    const parts = [];
    if (missing.length > 0) parts.push(`缺 ${missing.join("、")}`);
    if (extra.length > 0) parts.push(`多了 ${extra.join("、")}`);
    throw new TerminalStageError(`纯终端包要另给的程序不对：${parts.join("；")}`);
  }
  return [
    ...wanted.map((program) => ({
      path: program,
      type: "file",
      mode: PROGRAM_MODE,
      source: programs[program],
    })),
    ...Object.entries(TERMINAL_BIN_LINKS).map(([linkPath, target]) => ({
      path: linkPath,
      type: "link",
      mode: LINK_MODE,
      link: target,
    })),
    { path: PACKAGE_KIND_FILE, type: "file", mode: DATA_MODE, content: kind },
  ];
}

/** 报错和日志里一个要加的条目的说法。 */
export function describeAddition(entry) {
  const mode = entry.mode.toString(OCTAL);
  if (entry.type === "link") return `软链 ${entry.path} → ${entry.link}`;
  const from = entry.source ? `取自 ${entry.source}` : `内容 ${JSON.stringify(entry.content)}`;
  return `文件 ${entry.path}（${mode}，${from}）`;
}
