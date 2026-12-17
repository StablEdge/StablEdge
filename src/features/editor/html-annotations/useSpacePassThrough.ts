/**
 * 注释模式下按住 Space 临时放行：覆盖层不拦指针，用户可以直接滚动、点击预览页面；
 * 松开 Space 恢复注释。
 *
 * - 焦点在输入框、文本域、可编辑区域（含评论框、对话输入框）里时 Space 是打字，不触发；
 *   焦点在预览区域外的其他控件上也不管，只认预览区域内（或焦点在 body 上）的 Space。
 * - 输入法组字期间不触发。
 * - 放行期间点进页面，焦点会进到 iframe：iframe 里的 keyup / 失焦同样恢复。
 * - 窗口失焦（切走应用）时恢复，避免松开的 keyup 收不到而一直放行。
 */
import { useEffect, useState, type RefObject } from "react";
import { SPACE_KEY } from "./constants";
import { focusInPreview, isComposingEvent } from "./escapeScope";

/** Space 有自己含义的控件：输入框里是打字，按钮上是点击（如注释开关）。 */
const SPACE_OWNING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "BUTTON"]);

/** 元素是否自己处理 Space（打字或按钮点击）。 */
export function isTypingTarget(el: Element | null): boolean {
  if (!el) return false;
  if (SPACE_OWNING_TAGS.has(el.tagName)) return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

function isSpace(event: KeyboardEvent): boolean {
  return event.key === SPACE_KEY;
}

/** 这次 Space 该不该放行：焦点在预览区域内（或 body 上）且不在输入控件里。 */
function shouldPass(event: KeyboardEvent, iframe: HTMLIFrameElement | null): boolean {
  if (!isSpace(event) || isComposingEvent(event)) return false;
  const focused = document.activeElement;
  if (isTypingTarget(focused)) return false;
  return !focused || focused === document.body || focusInPreview(iframe);
}

export function useSpacePassThrough(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  active: boolean,
): boolean {
  const [passing, setPassing] = useState(false);

  useEffect(() => {
    if (!active) {
      setPassing(false);
      return;
    }
    const iframe = iframeRef.current;
    const release = () => setPassing(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldPass(event, iframeRef.current)) return;
      // 不让 Space 滚动主界面或触发获得焦点的按钮。
      event.preventDefault();
      setPassing(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (isSpace(event)) release();
    };
    // 焦点只是移进了预览页面（放行期间点了页面）不算失焦。
    const onWindowBlur = () => {
      if (document.activeElement !== iframeRef.current) release();
    };
    let frameWin: Window | null = null;
    const attachFrame = () => {
      frameWin?.removeEventListener("keyup", onKeyUp, true);
      frameWin?.removeEventListener("blur", release);
      try {
        frameWin = iframe?.contentWindow ?? null;
        frameWin?.addEventListener("keyup", onKeyUp, true);
        frameWin?.addEventListener("blur", release);
      } catch {
        frameWin = null;
      }
    };
    attachFrame();
    iframe?.addEventListener("load", attachFrame);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      frameWin?.removeEventListener("keyup", onKeyUp, true);
      frameWin?.removeEventListener("blur", release);
      iframe?.removeEventListener("load", attachFrame);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [active, iframeRef]);

  return active && passing;
}
