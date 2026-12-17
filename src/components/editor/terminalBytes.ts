const CURSOR_POSITION_REPORT = new RegExp(`${String.fromCharCode(27)}\\[\\d+;\\d+R`, "g");

/**
 * 后端 PTY 已应答 DSR（`ESC[6n`）；xterm 回放历史时产生的重复/过期应答
 * 若再写回 shell，会被当作按键插进正在输入的命令里。
 */
export function stripCursorPositionReports(data: string): string {
  return data.replace(CURSOR_POSITION_REPORT, "");
}

/** base64 → 原始字节，交给 xterm 自行做 UTF-8 / ANSI 解析。 */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
