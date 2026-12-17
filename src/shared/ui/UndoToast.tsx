/**
 * 可撤销轻提示的渲染端（设计稿 project-ui §3.1，自 `ForkReleaseToast` 抽出）：底部居中，
 * 文案 + 动作链接（撤销 / 在设置中查看 …）+ 底部一条随时间走完的细条，到时自动收起。
 */
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { InlineAlert } from "./InlineAlert";
import { useOverlayBrowserAvoidance } from "./overlay/browserAvoidance";
import { useUndoToastStore } from "./undoToastStore";

export const UNDO_TOAST_CLASS =
  "fixed bottom-6 left-1/2 z-50 -translate-x-1/2 whitespace-nowrap shadow-chat-pop";
const UNDO_TOAST_ACTION_CLASS = "text-brand hover:text-brand-hover";
const UNDO_TOAST_BAR_CLASS =
  "pointer-events-none absolute inset-x-2 bottom-0.5 h-0.5 overflow-hidden rounded-full bg-line-hairline";
const UNDO_TOAST_BAR_FILL_CLASS =
  "block h-full origin-left bg-fg-subtle opacity-40 animate-undo-toast-drain reduce-motion:hidden";

let lastHostId = 0;

/**
 * 挂在需要显示提示的界面里；多处挂载时只有最后挂上的渲染：对话工作区切走时只是隐藏，
 * 侧栏的 Host 还在，设置页等后挂的 Host 要盖过它，提示才看得见；后挂的卸载后交回先挂的。
 */
export function UndoToastHost() {
  const idRef = useRef(0);
  if (idRef.current === 0) {
    lastHostId += 1;
    idRef.current = lastHostId;
  }
  const id = idRef.current;
  const toastRef = useRef<HTMLDivElement>(null);
  const primary = useUndoToastStore((s) => s.hosts[s.hosts.length - 1] === id);
  const current = useUndoToastStore((s) => s.current);
  const dismiss = useUndoToastStore((s) => s.dismiss);

  useEffect(() => {
    const { registerHost, unregisterHost } = useUndoToastStore.getState();
    registerHost(id);
    return () => unregisterHost(id);
  }, [id]);

  const seq = current?.seq;
  const durationMs = current?.durationMs;
  useEffect(() => {
    if (!primary || seq === undefined || durationMs === undefined) return;
    const timer = window.setTimeout(() => dismiss(seq), durationMs);
    return () => window.clearTimeout(timer);
  }, [primary, seq, durationMs, dismiss]);

  // 底部居中可能落在编辑器区。提示出现得频繁，只在真压到浏览器时让位，不压到就不动浏览器。
  useOverlayBrowserAvoidance(Boolean(primary && current), { overlayRef: toastRef });
  if (!primary || !current) return null;
  const actions = current.actions ?? [];
  return createPortal(
    <InlineAlert
      key={current.seq}
      ref={toastRef}
      tone="neutral"
      role="status"
      data-testid={current.testId ?? "undo-toast"}
      className={UNDO_TOAST_CLASS}
      actions={
        actions.length > 0
          ? actions.map((action) => (
              <button
                key={action.key}
                type="button"
                className={UNDO_TOAST_ACTION_CLASS}
                onClick={() => {
                  action.onSelect();
                  dismiss(current.seq);
                }}
              >
                {action.label}
              </button>
            ))
          : undefined
      }
    >
      {current.message}
      <span aria-hidden="true" className={UNDO_TOAST_BAR_CLASS}>
        <i
          className={UNDO_TOAST_BAR_FILL_CLASS}
          style={{ animationDuration: `${current.durationMs}ms` }}
        />
      </span>
    </InlineAlert>,
    document.body,
  );
}
