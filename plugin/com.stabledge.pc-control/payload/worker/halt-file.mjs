/* 暂停/中止标志文件：Worker 写，host.ps1 在每个输入事件间隙读（halt-native.cs 的 PcHalt.CheckHalt）。
 * 宿主是同步单线程、读不到 Worker 的异步消息，所以用文件做共享标志；内容是错误码（USER_PAUSED / USER_STOPPED）。 */
import fs from "node:fs";
import path from "node:path";
import { HALT_FILE_PREFIX, HALT_FILE_EXT } from "./overlay-constants.mjs";

export function haltFilePath(dir, pid = process.pid) {
  return path.join(dir, `${HALT_FILE_PREFIX}${pid}${HALT_FILE_EXT}`);
}

/* halt-<pid>.flag 以及原子写入时的 halt-<pid>.flag.tmp；其它文件一律不算 */
const TMP_SUFFIX = ".tmp";
const FLAG_NAME = new RegExp(`^${HALT_FILE_PREFIX}(\\d+)${HALT_FILE_EXT.replace(".", "\\.")}(?:\\${TMP_SUFFIX})?$`);

/* process.kill(pid, 0)：只探测不发信号。ESRCH = 进程不存在；EPERM = 存在但无权限（算活着） */
export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

/* Worker 崩溃后数据目录里会留下 halt-<pid>.flag：启动时只清理本前缀、且 pid 已不存在的旧文件，不碰其它文件。
 * 仍在运行的其它 Worker（多个实例、或 pid 复用）的标志保留。返回被删掉的文件名。 */
export function sweepStaleHaltFiles(dir, { selfPid = process.pid, isAlive = pidAlive, log = () => {} } = {}) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const removed = [];
  for (const name of names) {
    const m = FLAG_NAME.exec(name);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === selfPid || isAlive(pid)) continue;
    try { fs.rmSync(path.join(dir, name), { force: true }); removed.push(name); }
    catch (e) { log("stale halt flag cleanup failed", name, e?.message || String(e)); }
  }
  return removed;
}

export function createHaltFile(file, log = () => {}) {
  let current = null;
  return {
    path: file,
    set(code) {
      if (current === code) return;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // 先写临时文件再改名：宿主不会读到半截内容
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, code, "ascii");
        fs.renameSync(tmp, file);
        current = code;
      } catch (e) { log("halt flag write failed", e?.message || String(e)); }
    },
    clear() {
      if (current === null && !fs.existsSync(file)) return;
      try { fs.rmSync(file, { force: true }); current = null; } catch (e) { log("halt flag clear failed", e?.message || String(e)); }
    },
    get value() { return current; },
  };
}
