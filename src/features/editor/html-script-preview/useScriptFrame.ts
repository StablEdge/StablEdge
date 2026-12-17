/**
 * 内嵌预览的脚本运行部分：要不要跑（页面有脚本 + 「运行脚本」开着）、会话、iframe 地址、
 * 保存后刷新、滚动恢复、页面报上来的资源 / 脚本问题。
 *
 * - 页面从磁盘加载（Q6：未保存的修改第二期再实时跑），所以「要不要脚本」优先按磁盘内容判定；
 *   缓冲区里刚敲出 `<script` 也先把预览条亮出来。
 * - 保存（磁盘原文变了）、页面引用的本地文件变了（登记进 `inlinePreviewRegistry`，依赖 = 直接引用
 *   + 引用链上的 html / css / js）、点「重新运行」都只重新加载同一个会话（地址加重载序号），
 *   防抖合并；换联网档位由会话 hook 开新会话。
 * - 重新加载前桥最后一次报的滚动位置，在新文档 `ready` 后发 `restore-scroll` 还原（换文件不还原）。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { HTML_SCRIPT_TAG_RE } from "../disk-sync/constants";
import { readHtmlDependencies } from "../disk-sync/htmlDependencies";
import { htmlNeedsScriptRuntime } from "../disk-sync/htmlScriptDetect";
import {
  registerInlinePreview,
  setInlinePreviewDeps,
  unregisterInlinePreview,
} from "../disk-sync/inlinePreviewRegistry";
import { collectPreviewChain } from "../disk-sync/previewChain";
import { postToPreview, type BridgeInbound, type ScrollPoint } from "./bridgeProtocol";
import {
  PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS,
  RUN_SCRIPTS_PREF,
  SCRIPT_ISSUES_MAX,
  SCRIPT_RELOAD_DEBOUNCE_MS,
  SCRIPT_RELOAD_QUERY,
} from "./constants";
import {
  HTML_PREVIEW_SESSION_STATUS,
  useHtmlPreviewSession,
  type HtmlPreviewSessionState,
} from "./useHtmlPreviewSession";
import { usePreviewBridge } from "./usePreviewBridge";

/** 预览条显示的状态。 */
export const SCRIPT_BAR_STATE = {
  RUNNING: "running",
  STARTING: "starting",
  OFF: "off",
  FAILED: "failed",
} as const;
export type ScriptBarState = (typeof SCRIPT_BAR_STATE)[keyof typeof SCRIPT_BAR_STATE];

export const SCRIPT_ISSUE_KIND = { BLOCKED: "blocked", FAILED: "failed" } as const;
export type ScriptIssueKind = (typeof SCRIPT_ISSUE_KIND)[keyof typeof SCRIPT_ISSUE_KIND];

/** 一条没加载的资源：被联网档位（CSP）挡住，或请求失败（多半在文件所在目录之外）。 */
export interface ScriptIssue {
  kind: ScriptIssueKind;
  url: string;
}

export function scriptBarState(runScripts: boolean, status: string): ScriptBarState {
  if (!runScripts) return SCRIPT_BAR_STATE.OFF;
  if (status === HTML_PREVIEW_SESSION_STATUS.READY) return SCRIPT_BAR_STATE.RUNNING;
  if (status === HTML_PREVIEW_SESSION_STATUS.FAILED) return SCRIPT_BAR_STATE.FAILED;
  return SCRIPT_BAR_STATE.STARTING;
}

/** 会话地址加上重载序号；序号为 0 时原样返回。 */
export function withReloadSeq(url: string, seq: number): string {
  if (seq === 0) return url;
  const next = new URL(url);
  next.searchParams.set(SCRIPT_RELOAD_QUERY, String(seq));
  return next.toString();
}

/** 记一条资源问题：同一地址只记一次，最多 {@link SCRIPT_ISSUES_MAX} 条。 */
export function addIssue(issues: readonly ScriptIssue[], issue: ScriptIssue): ScriptIssue[] {
  if (issues.length >= SCRIPT_ISSUES_MAX) return issues as ScriptIssue[];
  if (issues.some((item) => item.url === issue.url)) return issues as ScriptIssue[];
  return [...issues, issue];
}

async function scriptDeps(path: string): Promise<string[]> {
  const [direct, chain] = await Promise.all([
    readHtmlDependencies(path).catch(() => [] as string[]),
    collectPreviewChain(path)
      .then((c) => c.files)
      .catch(() => [] as string[]),
  ]);
  return [path, ...direct, ...chain];
}

export interface ScriptFrameState {
  /** 页面有脚本：预览条要出现（Q8：没有脚本时整条隐藏）。 */
  hasScript: boolean;
  runScripts: boolean;
  setRunScripts: (on: boolean) => void;
  barState: ScriptBarState;
  session: HtmlPreviewSessionState;
  /** 脚本 iframe 的地址；null 表示没有可用会话（显示静态预览）。 */
  src: string | null;
  issues: readonly ScriptIssue[];
  /** 页面最近一次脚本报错（截断过的页面文本）。 */
  scriptError: string | null;
  /** 重新加载页面（同一会话）。 */
  rerun: () => void;
}

export function useScriptFrame(
  path: string,
  content: string,
  diskContent: string | undefined,
  frameRef: RefObject<HTMLIFrameElement | null>,
): ScriptFrameState {
  const runPref = useUiPreferences((s) => s.values[PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS]);
  const runScripts = runPref !== RUN_SCRIPTS_PREF.OFF;
  const hasScript =
    htmlNeedsScriptRuntime(diskContent ?? content) || HTML_SCRIPT_TAG_RE.test(content);
  const session = useHtmlPreviewSession(path, hasScript && runScripts);
  const [seq, setSeq] = useState(0);
  const [issues, setIssues] = useState<readonly ScriptIssue[]>([]);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const lastScrollRef = useRef<{ path: string; scroll: ScrollPoint } | null>(null);
  const pendingRestoreRef = useRef<ScrollPoint | null>(null);
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const rerun = useCallback(() => {
    if (reloadTimerRef.current !== null) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null;
      setSeq((n) => n + 1);
    }, SCRIPT_RELOAD_DEBOUNCE_MS);
  }, []);
  useEffect(
    () => () => {
      if (reloadTimerRef.current !== null) clearTimeout(reloadTimerRef.current);
    },
    [],
  );

  const ready = session.status === HTML_PREVIEW_SESSION_STATUS.READY;
  // 页面引用的本地文件变了 → 重新加载。
  useEffect(() => {
    if (!ready) return;
    const id = registerInlinePreview(rerun);
    let alive = true;
    void scriptDeps(path).then((deps) => {
      if (alive) void setInlinePreviewDeps(id, deps);
    });
    return () => {
      alive = false;
      unregisterInlinePreview(id);
    };
  }, [ready, path, rerun]);

  // 保存（磁盘原文变了）→ 重新加载；首次挂载与换文件不算。
  const diskRef = useRef({ path, diskContent });
  useEffect(() => {
    const prev = diskRef.current;
    diskRef.current = { path, diskContent };
    if (prev.path === path && prev.diskContent !== diskContent) rerun();
  }, [path, diskContent, rerun]);

  const src = session.url ? withReloadSeq(session.url, seq) : null;
  // 地址变了就是新文档：同一文件内记下要还原的滚动位置。用 layout effect 和新地址在同一次提交里
  // 落定：普通 effect 可能排到新文档的 ready 之后才跑，那次 ready 就还原不了。
  useLayoutEffect(() => {
    const last = lastScrollRef.current;
    pendingRestoreRef.current = last && last.path === path ? last.scroll : null;
  }, [src, path]);
  // 清掉旧文档报的问题。
  useEffect(() => {
    setIssues([]);
    setScriptError(null);
  }, [src, path]);

  const origin = session.origin;
  const onMessage = useCallback(
    (message: BridgeInbound) => {
      switch (message.type) {
        case "ready": {
          lastScrollRef.current = { path, scroll: message.scroll };
          const restore = pendingRestoreRef.current;
          pendingRestoreRef.current = null;
          if (restore && origin && (restore.x !== 0 || restore.y !== 0)) {
            postToPreview(frameRef.current?.contentWindow, origin, {
              type: "restore-scroll",
              scrollX: restore.x,
              scrollY: restore.y,
            });
            lastScrollRef.current = { path, scroll: restore };
          }
          break;
        }
        case "scroll":
          lastScrollRef.current = { path, scroll: message.scroll };
          break;
        case "csp-blocked":
          setIssues((prev) =>
            addIssue(prev, { kind: SCRIPT_ISSUE_KIND.BLOCKED, url: message.url }),
          );
          break;
        case "resource-error":
          setIssues((prev) => addIssue(prev, { kind: SCRIPT_ISSUE_KIND.FAILED, url: message.url }));
          break;
        case "script-error":
          setScriptError(message.message);
          break;
        default:
          break; // 快照消息由评论冻结处理
      }
    },
    [path, origin, frameRef],
  );
  usePreviewBridge(frameRef, origin, onMessage);

  const setRunScripts = useCallback((on: boolean) => {
    useUiPreferences
      .getState()
      .set(PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS, on ? RUN_SCRIPTS_PREF.ON : RUN_SCRIPTS_PREF.OFF);
  }, []);

  return {
    hasScript,
    runScripts,
    setRunScripts,
    barState: scriptBarState(runScripts, session.status),
    session,
    src,
    issues,
    scriptError,
    rerun,
  };
}
