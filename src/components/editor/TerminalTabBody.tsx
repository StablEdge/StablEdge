import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { useTerminalStore } from "../../stores/terminalStore";
import { safeDispose } from "./safeDispose";
import { PANE_TERMINAL_CLASS } from "../../shared/ui/paneScrollbarMetrics";
import { DENSITY_FIXED_CLASS } from "../../shared/theme/constants";
import { TerminalSessionInfoPanel } from "./TerminalSessionInfoPanel";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { scheduleFileMutationRefresh } from "../../stores/streamHandlers/fileRefresh";
import {
  TERMINAL_FONT_FAMILY,
  terminalTheme,
  useTerminalFontPx,
  useTerminalThemeVersion,
} from "./terminalTheme";
import { base64ToBytes, stripCursorPositionReports } from "./terminalBytes";
import { registerTerminalShellIntegration } from "../../features/terminal-workspace/terminalShellIntegration";
import { useTerminalContextMenu } from "../../features/terminal-workspace/useTerminalContextMenu";
import { installTerminalClipboardKeys } from "../../features/terminal-workspace/terminalClipboardKeys";
import { TerminalSelectionBar } from "../../features/terminal-workspace/selection/TerminalSelectionBar";
import {
  TERMINAL_FOCUS_EVENT,
  TERMINAL_HISTORY_CHANGED_EVENT,
} from "../../features/terminal-workspace/constants";
import { isForeignEditableFocused } from "./terminalFocusGuard";

/** 单次长轮询上限；后端会 clamp 到同一上限。 */
const CHUNK_WAIT_MS = 1000;
/** session 清理竞态时避免 command 错误形成紧密重试。 */
const CHUNK_ERROR_RETRY_MS = 250;

/** 等布局稳定后再 focus，避免首键落在未就绪的 textarea 上。 */
function afterLayout(run: () => void) {
  requestAnimationFrame(() => {
    requestAnimationFrame(run);
  });
}

/** 用户主动要求聚焦（历史面板跳转），始终 focus。 */
function scheduleTerminalFocus(term: Terminal) {
  afterLayout(() => term.focus());
}

/** 挂载或 active 被动变化时聚焦：用户正在终端外的输入框打字就不抢。 */
function schedulePassiveTerminalFocus(term: Terminal, host: HTMLElement | null) {
  afterLayout(() => {
    if (isForeignEditableFocused(document.activeElement, host)) return;
    term.focus();
  });
}

function writeTerminal(term: Terminal, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve) => term.write(bytes, resolve));
}

export function TerminalTabBody({
  shellId,
  active,
}: {
  shellId: string;
  /** 终端工作区当前是否正在显示此会话（保活时可为 false）。 */
  active: boolean;
}) {
  const sessions = useTerminalStore((s) => s.sessions);
  const setViewportGrid = useTerminalStore((s) => s.setViewportGrid);
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  /** 选区浮条要订阅 xterm 事件，实例变化需要触发重渲染，ref 做不到。 */
  const [termInstance, setTermInstance] = useState<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const pumpRef = useRef<(() => void) | null>(null);
  const syncSizeRef = useRef<(() => void) | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [infoOpen, setInfoOpen] = useState(false);
  const isDark = useThemeStore(selectIsDark);
  const themeVersion = useTerminalThemeVersion();
  const fontPx = useTerminalFontPx("body");
  const fontPxRef = useRef(fontPx);
  fontPxRef.current = fontPx;
  const contextMenu = useTerminalContextMenu(termRef);

  const session = sessions.find((s) => s.shell_id === shellId) ?? null;
  const sessionRef = useRef(session);
  sessionRef.current = session;

  useEffect(() => {
    if (!active) setInfoOpen(false);
  }, [active]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      allowTransparency: true,
      cursorBlink: activeRef.current,
      convertEol: false,
      fontSize: fontPxRef.current,
      fontFamily: TERMINAL_FONT_FAMILY,
      theme: terminalTheme(document.documentElement.classList.contains("dark")),
      scrollback: 5000,
      // ConPTY 在增加终端行数时不会像 POSIX PTY 一样把 scrollback 拉回视口，而会
      // 生成空白行。告知 xterm 后启用其官方补偿逻辑，避免缩放窗口累积空白历史。
      windowsPty:
        sessionRef.current?.kind === "local" && navigator.userAgent.includes("Windows")
          ? { backend: "conpty" }
          : undefined,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    installTerminalClipboardKeys(term);
    termRef.current = term;
    fitRef.current = fit;
    setTermInstance(term);
    const integrationSub = registerTerminalShellIntegration(term, {
      shellId,
      getCwd: () => sessionRef.current?.cwd ?? "",
      onRecorded: () => window.dispatchEvent(new Event(TERMINAL_HISTORY_CHANGED_EVENT)),
      // 用户在内置终端跑完一条命令后，文件工作区没有任何刷新信号（无 FS watcher，
      // 面板显隐也不再卸载重挂），这里对齐 agent file_* / terminal 工具的节流整树刷新。
      onCommandCompleted: () => scheduleFileMutationRefresh(),
    });

    const dataSub = term.onData((data) => {
      const input = stripCursorPositionReports(data);
      if (!input) return;
      void invokeCmd(CMD.TERMINAL_WRITE, { shellId, input }).catch(() => {});
    });
    const focusFromHistory = (event: Event) => {
      if ((event as CustomEvent<string>).detail === shellId) scheduleTerminalFocus(term);
    };
    window.addEventListener(TERMINAL_FOCUS_EVENT, focusFromHistory);

    let resizeFrame: number | undefined;
    let lastRows = 0;
    let lastCols = 0;
    const syncSize = () => {
      if (!activeRef.current) return;
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = undefined;
        if (!activeRef.current) return;
        try {
          fit.fit();
        } catch {
          return;
        }
        if (term.rows === lastRows && term.cols === lastCols) return;
        lastRows = term.rows;
        lastCols = term.cols;
        setViewportGrid(term.rows, term.cols);
        void invokeCmd(CMD.TERMINAL_RESIZE, {
          shellId,
          rows: term.rows,
          cols: term.cols,
        }).catch(() => {});
      });
    };
    syncSizeRef.current = syncSize;

    const observer = new ResizeObserver(() => syncSize());
    observer.observe(host);

    let cursor = 0;
    let stopped = false;
    let running = false;
    let retryTimer: number | undefined;
    const pump = async () => {
      if (stopped || running || !activeRef.current) return;
      running = true;
      let failed = false;
      let shouldContinue = true;
      try {
        const chunk = await invokeCmd(CMD.TERMINAL_READ_CHUNK, {
          shellId,
          fromCursor: cursor,
          waitMs: CHUNK_WAIT_MS,
        });
        if (stopped || !activeRef.current) return;
        if (chunk.data_base64) {
          await writeTerminal(term, base64ToBytes(chunk.data_base64));
        }
        cursor = chunk.cursor;
        shouldContinue = chunk.status === "running" || Boolean(chunk.data_base64);
      } catch {
        failed = true;
        // session 可能已被清理；终端工作区刷新列表后会收敛可见会话。
      } finally {
        running = false;
        if (!stopped && activeRef.current && shouldContinue) {
          if (failed) {
            retryTimer = window.setTimeout(() => void pump(), CHUNK_ERROR_RETRY_MS);
          } else {
            void pump();
          }
        }
      }
    };
    pumpRef.current = () => void pump();

    if (activeRef.current) {
      syncSize();
      void pump();
      schedulePassiveTerminalFocus(term, host);
    }

    return () => {
      stopped = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      observer.disconnect();
      window.removeEventListener(TERMINAL_FOCUS_EVENT, focusFromHistory);
      safeDispose(dataSub);
      safeDispose(integrationSub);
      try {
        term.blur();
      } catch {
        // 宿主可能已从 DOM 摘除，blur 只是收尾动作，失败无碍。
      }
      // 终端标签的关闭同样不该因为一次释放竞态白掉整个窗口（见 `safeDisposeAll`）。
      safeDispose(term);
      termRef.current = null;
      setTermInstance(null);
      fitRef.current = null;
      pumpRef.current = null;
      syncSizeRef.current = null;
    };
  }, [shellId, setViewportGrid]);

  useEffect(() => {
    const term = termRef.current;
    if (term) term.options.theme = terminalTheme(isDark);
  }, [isDark, themeVersion]);

  useEffect(() => {
    const term = termRef.current;
    if (!term || term.options.fontSize === fontPx) return;
    term.options.fontSize = fontPx;
    // 字号变了行列数也变，走同一条尺寸同步把新网格报给 PTY。
    syncSizeRef.current?.();
  }, [fontPx]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;

    if (!active) {
      term.options.cursorBlink = false;
      term.blur();
      return;
    }

    term.options.cursorBlink = true;
    syncSizeRef.current?.();
    pumpRef.current?.();
    schedulePassiveTerminalFocus(term, hostRef.current);
  }, [active, shellId]);

  const focusTerminal = () => {
    termRef.current?.focus();
  };

  return (
    <div
      className={`${DENSITY_FIXED_CLASS} relative h-full min-h-0 bg-surface text-fg`}
      onMouseDownCapture={focusTerminal}
    >
      <TerminalSessionInfoPanel
        session={session}
        open={infoOpen}
        onToggle={() => setInfoOpen((v) => !v)}
        onClose={() => setInfoOpen(false)}
      />
      {/*
       * 内边距加在 xterm 宿主元素上而不是外层：FitAddon 按宿主的**内容盒**
       * （computed height/width 已排除 padding）反推行列数，所以这里留白不会
       * 让最后一行/最右一列被裁掉。宿主和 xterm 渲染层统一使用 terminal pane
       * 的语义底色，避免透明 canvas 与 padding 之间出现色差。
       * 右侧不留内边距：xterm 滚动条贴 `.xterm` 右缘绘制，留白会让它悬在面板内侧；
       * FitAddon 按 xterm 默认 14px 预留滚动条宽度，文字不会被盖住；贴边宽滚动条
       * （`PANE_TERMINAL_CLASS`，12px）落在这 14px 里，列数不变。
       */}
      <div
        ref={hostRef}
        data-terminal-canvas-host
        onContextMenu={contextMenu.onContextMenu}
        className={`terminal-canvas-host ${PANE_TERMINAL_CLASS} h-full min-h-0 overflow-hidden py-2 pl-4 pr-0`}
      />
      {contextMenu.menuElement}
      {active && <TerminalSelectionBar term={termInstance} session={session} />}
    </div>
  );
}
