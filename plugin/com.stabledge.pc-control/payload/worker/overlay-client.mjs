/* 覆盖层进程客户端：spawn 常驻的 overlay.ps1，双向 NDJSON。
 * Worker → 覆盖层：{t:"init"|"view"|"point"|"box"|"capture"|"quit", ...}
 * 覆盖层 → Worker：{ev:"ready"|"hotkeys"|"click"|"hotkey"|"bar"|"ack"|"log", ...}；进程退出时本地合成 {ev:"gone"}
 * 覆盖层只是显示与输入采集：挂掉或起不来时电脑控制照常工作（只是看不到覆盖层），最多重启 OVERLAY_MAX_STARTS 次。
 * 事件只在插件内部流转（覆盖层 → Worker 内存状态），不经过、也不主动调用宿主。 */
import { OVERLAY_ACK_TIMEOUT_MS, OVERLAY_READY_TIMEOUT_MS, OVERLAY_MAX_STARTS } from "./overlay-constants.mjs";
import { asciiJson } from "./overlay-view.mjs";

export const MSG = Object.freeze({ INIT: "init", VIEW: "view", POINT: "point", BOX: "box", CAPTURE: "capture", QUIT: "quit" });
export const EV = Object.freeze({ READY: "ready", HOTKEYS: "hotkeys", CLICK: "click", HOTKEY: "hotkey", BAR: "bar", ACK: "ack", LOG: "log", GONE: "gone" });
const STDERR_KEEP = 2000;

/* spawnProc(): 返回 ChildProcess 形状的对象（便于单测注入假进程） */
export function createOverlayClient({ spawnProc, init, onEvent, log = () => {} }) {
  let proc = null;
  let starts = 0;
  let buf = "";
  let ackSeq = 1;
  const acks = new Map();
  const info = { running: false, ready: false, affinity: null, hotkeys: null, starts: 0, error: null };

  function handleLine(line) {
    let m; try { m = JSON.parse(line); } catch { log("bad overlay line", line.slice(0, 200)); return; }
    if (m.ev === EV.READY) { info.ready = true; info.affinity = Boolean(m.affinity); }
    else if (m.ev === EV.HOTKEYS) info.hotkeys = Array.isArray(m.results) ? m.results : null;
    else if (m.ev === EV.ACK) { const r = acks.get(m.id); if (r) { acks.delete(m.id); r(true); } return; }
    else if (m.ev === EV.LOG) { log("overlay", String(m.msg ?? "")); return; }
    onEvent(m);
  }

  function start() {
    if (proc || starts >= OVERLAY_MAX_STARTS) return proc;
    starts++; info.starts = starts;
    let p;
    try { p = spawnProc(); } catch (e) { info.error = e?.message || String(e); return null; }
    proc = p; info.running = true; info.ready = false; buf = "";
    let stderr = "";
    const readyTimer = setTimeout(() => { if (proc === p && !info.ready) info.error = "overlay ready timeout"; }, OVERLAY_READY_TIMEOUT_MS);
    readyTimer.unref?.();
    p.stdout.setEncoding?.("utf8");
    p.stdout.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line) handleLine(line);
      }
    });
    p.stderr?.setEncoding?.("utf8");
    p.stderr?.on("data", (d) => { stderr = (stderr + d).slice(-STDERR_KEEP); });
    const dead = (why) => {
      clearTimeout(readyTimer);
      if (proc !== p) return;
      proc = null; info.running = false; info.ready = false;
      info.error = `overlay exited (${why})${stderr ? ": " + stderr.trim().slice(-400) : ""}`;
      for (const r of acks.values()) r(false);
      acks.clear();
      // 覆盖层没了：控制条也没了，禁点区随之失效
      onEvent({ ev: EV.BAR, rect: null });
      // 覆盖会话一并收掉
      onEvent({ ev: EV.GONE });
    };
    p.on("exit", (code) => dead(`exit ${code}`));
    p.on("error", (e) => dead(e?.code || e?.message));
    p.stdin.on?.("error", () => { /* 进程退出时写管道报错，由 exit 处理 */ });
    write({ t: MSG.INIT, ...init() });
    return p;
  }

  function write(msg) {
    if (!proc) return false;
    try { proc.stdin.write(`${asciiJson(msg)}\n`); return true; } catch { return false; }
  }

  function send(msg) { if (!proc) start(); return write(msg); }

  /* 发消息并等覆盖层处理完（ack，最多 OVERLAY_ACK_TIMEOUT_MS）；覆盖层不在或超时返回 false，调用方照常继续 */
  function request(msg) {
    if (!proc) start();
    if (!proc || !info.ready) { write(msg); return Promise.resolve(false); }
    const id = ackSeq++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { acks.delete(id); resolve(false); }, OVERLAY_ACK_TIMEOUT_MS);
      acks.set(id, (ok) => { clearTimeout(timer); resolve(ok); });
      if (!write({ ...msg, id })) { clearTimeout(timer); acks.delete(id); resolve(false); }
    });
  }

  /* 截图前隐藏 / 截图后恢复 */
  function capture(hide) { return proc && info.ready ? request({ t: MSG.CAPTURE, hide }) : Promise.resolve(false); }

  function stop() {
    if (!proc) return;
    write({ t: MSG.QUIT });
    try { proc.kill(); } catch { /* 进程可能已退出 */ }
    proc = null; info.running = false;
  }

  return { start, send, request, capture, stop, info, get running() { return Boolean(proc); } };
}
