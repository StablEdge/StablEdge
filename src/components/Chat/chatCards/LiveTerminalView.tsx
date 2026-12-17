import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { selectIsDark, useThemeStore } from "../../../stores/themeStore";
import { safeDispose } from "../../editor/safeDispose";
import {
  TERMINAL_FONT_FAMILY,
  terminalTheme,
  useTerminalFontPx,
  useTerminalThemeVersion,
} from "../../editor/terminalTheme";
import { base64ToBytes } from "../../editor/terminalBytes";
import { useNearViewport } from "../../../features/chat/render-window/useNearViewport";
import { TerminalSelectionBar } from "../../../features/terminal-workspace/selection/TerminalSelectionBar";
import { useTerminalStore } from "../../../stores/terminalStore";
import { DENSITY_FIXED_CLASS } from "../../../shared/theme/constants";
import {
  CHAT_TERMINAL_CANVAS_CLASS,
  CHAT_TERMINAL_FONT_TIER,
} from "../../../features/chat/surface/chatTerminalStyles";
import {
  LIVE_TERMINAL_SCROLLBACK,
  useLiveTerminalLayout,
  type LiveTerminalLayoutMode,
} from "./liveTerminalLayout";

const CHUNK_WAIT_MS = 1000;
const CHUNK_ERROR_RETRY_MS = 1000;
/** 读失败达到此次数视为会话已不在（被清理 / 宿主重启），交回静态输出。 */
const CHUNK_MAX_FAILURES = 3;

function writeTerminal(term: Terminal, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve) => term.write(bytes, resolve));
}

/**
 * 对话卡片内的只读 xterm：跟随常驻 terminal session 的实时输出。
 *
 * 只读且不改 PTY 尺寸——同一会话可能正在终端工作区里被用户操作，卡片按自己的宽度
 * 折行即可。仅在卡片接近视口时创建 xterm，离开即释放；重新进入从头回放宿主缓冲。
 *
 * 外层是裁切容器（高度来自 heightClassName），里层是 xterm 宿主；默认里层撑满外层。
 * fitContent / tailPreview 时两层高度由 useLiveTerminalLayout 按输出行数改写。
 */
export function LiveTerminalView({
  shellId,
  onUnavailable,
  heightClassName = "h-56",
  surface = "chat",
  fitContent = false,
  tailPreview = false,
}: {
  shellId: string;
  /** 会话读不到时回调，调用方改回静态输出。 */
  onUnavailable: () => void;
  /** 卡片内固定高度；临时终端弹窗里撑满。 */
  heightClassName?: string;
  /** chat：与对话里的终端雾块同底色；workspace：与终端工作区同底色。 */
  surface?: "chat" | "workspace";
  /** 高度跟随已输出行数（展开全部），没有内部滚动；heightClassName 只作测量前占位。 */
  fitContent?: boolean;
  /** 尾部预览：保持 heightClassName 的高度，最后一行有效输出贴底，空的光标行不占位。 */
  tailPreview?: boolean;
}) {
  const [clip, setClip] = useState<HTMLDivElement | null>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const layoutMode: LiveTerminalLayoutMode = fitContent ? "fit" : tailPreview ? "tail" : "fixed";
  const near = useNearViewport(host);
  const isDark = useThemeStore(selectIsDark);
  const themeVersion = useTerminalThemeVersion();
  const fontPx = useTerminalFontPx(CHAT_TERMINAL_FONT_TIER);
  const fontPxRef = useRef(fontPx);
  fontPxRef.current = fontPx;
  const termRef = useRef<Terminal | null>(null);
  const [termInstance, setTermInstance] = useState<Terminal | null>(null);
  const session = useTerminalStore((s) => s.sessions.find((x) => x.shell_id === shellId) ?? null);
  const fitRef = useRef<FitAddon | null>(null);
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;

  useEffect(() => {
    if (!host || !near) return undefined;
    const term = new Terminal({
      allowTransparency: true,
      disableStdin: true,
      cursorBlink: false,
      cursorInactiveStyle: "none",
      convertEol: false,
      fontSize: fontPxRef.current,
      fontFamily: TERMINAL_FONT_FAMILY,
      theme: terminalTheme(document.documentElement.classList.contains("dark")),
      scrollback: LIVE_TERMINAL_SCROLLBACK,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;
    setTermInstance(term);

    let resizeFrame: number | undefined;
    const syncSize = () => {
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = undefined;
        try {
          fit.fit();
        } catch {
          // 宿主暂时不可见（折叠 / 离屏）时 fit 会抛，下次尺寸变化再算。
        }
      });
    };
    const observer = new ResizeObserver(() => syncSize());
    observer.observe(host);
    syncSize();

    let cursor = 0;
    let failures = 0;
    let stopped = false;
    let retryTimer: number | undefined;
    const pump = async () => {
      if (stopped) return;
      let delay = 0;
      try {
        const chunk = await invokeCmd(CMD.TERMINAL_READ_CHUNK, {
          shellId,
          fromCursor: cursor,
          waitMs: CHUNK_WAIT_MS,
        });
        if (stopped) return;
        failures = 0;
        if (chunk.data_base64) await writeTerminal(term, base64ToBytes(chunk.data_base64));
        cursor = chunk.cursor;
        if (chunk.status !== "running" && !chunk.data_base64) return;
      } catch {
        failures += 1;
        if (failures >= CHUNK_MAX_FAILURES) {
          if (!stopped) onUnavailableRef.current();
          return;
        }
        delay = CHUNK_ERROR_RETRY_MS;
      }
      if (!stopped) retryTimer = window.setTimeout(() => void pump(), delay);
    };
    void pump();

    return () => {
      stopped = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      observer.disconnect();
      safeDispose(term);
      termRef.current = null;
      setTermInstance(null);
      fitRef.current = null;
    };
  }, [host, near, shellId]);

  const relayout = useLiveTerminalLayout(termInstance, clip, host, layoutMode);

  useEffect(() => {
    const term = termRef.current;
    if (term) term.options.theme = terminalTheme(isDark);
  }, [isDark, themeVersion]);

  useEffect(() => {
    const term = termRef.current;
    if (!term || term.options.fontSize === fontPx) return;
    term.options.fontSize = fontPx;
    try {
      fitRef.current?.fit();
    } catch {
      // 宿主暂时不可见时下次尺寸变化再算。
    }
    // 行高变了：按新单元格高度重算展开 / 预览高度。
    relayout();
  }, [fontPx, relayout]);

  return (
    <>
      <div
        ref={setClip}
        data-testid="terminal-live-clip"
        className={`${DENSITY_FIXED_CLASS} relative ${heightClassName} min-h-0 overflow-hidden`}
      >
        <div
          ref={setHost}
          data-testid="terminal-live-view"
          className={`terminal-canvas-host ${
            surface === "chat" ? CHAT_TERMINAL_CANVAS_CLASS : ""
          } relative h-full min-h-0 overflow-hidden`}
        />
      </div>
      <TerminalSelectionBar term={termInstance} session={session} />
    </>
  );
}
