/**
 * Linux 主窗口 / 工作区窗口的圆角开关（linux/gui 分支专用）。
 *
 * 窗口是无边框 + 透明：Windows 11 的圆角由 DWM 画、macOS 由系统画，Linux 上没有任何一层
 * 替它画，只能页面自己裁。效果全部由 index.css「Linux 窗口圆角」规则块承担，这里只决定
 * `<html>` 上挂不挂开关：
 * - 只在 Linux 宿主的主窗口 / 工作区窗口里装；插件窗口壳页、悬浮 IM 窗等一概不装：
 *   无边框插件窗口除插件自绘内容外必须完全透明，宿主不能给它添描边或裁角；
 * - 岛形态（`data-app-form="island"`）的形状由小球 / 胶囊自己画；
 * - 最大化 / 全屏时窗口贴满屏幕，四角留出的透明缺口会露出桌面，去掉。
 *
 * 在 `main.tsx` 里按窗口装一次，不挂在 React 布局组件上：登录页、引导页、启动加载页
 * 也都显示在主窗口里，同样要圆角。
 */
import { WINDOW_LABEL } from "../../generated/ipc_constants";
import { isLinuxHost } from "../../platform/hostPlatform";
import { isPluginWindowShell } from "../../platform/pluginWindows";
import { currentWindowLabel } from "../../platform/windowIdentity";
import {
  queryCurrentWindowExpanded,
  subscribeMainWindowGeometryChanges,
} from "../../platform/windowGeometryEvents";
import {
  APP_FORM_ATTR,
  APP_FORM_ISLAND,
  WINDOW_CORNERS_ATTR,
  WINDOW_CORNERS_ROUNDED,
  WINDOW_CORNERS_SETTLE_MS,
} from "./constants";

/** 判定圆角所需的全部输入。 */
export interface WindowCornersState {
  linuxHost: boolean;
  windowLabel: string;
  pluginWindowShell: boolean;
  /** `<html data-app-form>` 的当前值，没有该属性时为 `null`。 */
  appForm: string | null;
  /** 最大化或全屏。 */
  expanded: boolean;
}

type WindowIdentity = Pick<WindowCornersState, "linuxHost" | "windowLabel" | "pluginWindowShell">;

/** 装控制器所需的环境；测试直接传对象。 */
export interface WindowCornersEnv extends WindowIdentity {
  root: HTMLElement;
  queryExpanded: () => Promise<boolean | null>;
  subscribeGeometry: (listener: () => void) => Promise<() => void>;
  requestFrame: (callback: () => void) => number;
  cancelFrame: (handle: number) => void;
}

const NOOP = () => {};

/** 主窗口与工作区窗口才是应用自己的无边框窗口；其它 label（插件窗口、IM 窗等）外形不归这里管。 */
export function isRoundedCornerWindowLabel(label: string): boolean {
  return label === WINDOW_LABEL.MAIN || label.startsWith(WINDOW_LABEL.WORKSPACE_PREFIX);
}

function isEligibleWindow(identity: WindowIdentity): boolean {
  return (
    identity.linuxHost &&
    !identity.pluginWindowShell &&
    isRoundedCornerWindowLabel(identity.windowLabel)
  );
}

/** 当前这一刻 `<html>` 是否应挂圆角开关。 */
export function shouldRoundWindowCorners(state: WindowCornersState): boolean {
  return isEligibleWindow(state) && state.appForm !== APP_FORM_ISLAND && !state.expanded;
}

export function applyWindowCorners(rounded: boolean, root: HTMLElement): void {
  if (rounded) {
    if (root.getAttribute(WINDOW_CORNERS_ATTR) !== WINDOW_CORNERS_ROUNDED) {
      root.setAttribute(WINDOW_CORNERS_ATTR, WINDOW_CORNERS_ROUNDED);
    }
  } else if (root.hasAttribute(WINDOW_CORNERS_ATTR)) {
    root.removeAttribute(WINDOW_CORNERS_ATTR);
  }
}

/** 非 Linux 宿主直接返回 `null`：Windows / macOS 上连窗口身份都不读，行为与之前完全一致。 */
function linuxWindowCornersEnv(): WindowCornersEnv | null {
  if (typeof document === "undefined" || !isLinuxHost()) return null;
  return {
    root: document.documentElement,
    linuxHost: true,
    windowLabel: currentWindowLabel(),
    pluginWindowShell: isPluginWindowShell(),
    queryExpanded: queryCurrentWindowExpanded,
    subscribeGeometry: subscribeMainWindowGeometryChanges,
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (handle) => cancelAnimationFrame(handle),
  };
}

/**
 * 装上圆角控制器，返回卸载函数；不符合条件的窗口返回空卸载函数，不挂任何监听。
 *
 * 展开态没有专门的宿主事件，跟 `useWindowResizeSync` 一样跟着几何变化回查：最大化、
 * 全屏、贴边最大化、拖标题栏退出最大化都会改窗口尺寸。几何事件复用
 * `subscribeMainWindowGeometryChanges`，同一帧内只查一次，查询在途时再来的变化合并成
 * 查完后补一次；停下后再补查一次兜住宿主标记晚到。
 */
export function installWindowCorners(
  env: WindowCornersEnv | null = linuxWindowCornersEnv(),
): () => void {
  if (!env || !isEligibleWindow(env)) return NOOP;
  const { root } = env;
  let disposed = false;
  let expanded = false;
  let frame = 0;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let querying = false;
  let requeryPending = false;
  let unlistenGeometry: (() => void) | null = null;

  const sync = () => {
    if (disposed) return;
    const appForm = root.getAttribute(APP_FORM_ATTR);
    applyWindowCorners(shouldRoundWindowCorners({ ...env, appForm, expanded }), root);
  };

  const refreshExpanded = () => {
    if (disposed) return;
    if (querying) {
      requeryPending = true;
      return;
    }
    querying = true;
    void env
      .queryExpanded()
      .catch(() => null)
      .then((next) => {
        querying = false;
        if (disposed) return;
        if (next !== null) expanded = next;
        sync();
        if (requeryPending) {
          requeryPending = false;
          refreshExpanded();
        }
      });
  };

  const onGeometryChange = () => {
    if (disposed) return;
    if (!frame) {
      frame = env.requestFrame(() => {
        frame = 0;
        refreshExpanded();
      });
    }
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      refreshExpanded();
    }, WINDOW_CORNERS_SETTLE_MS);
  };

  const observer = new MutationObserver(sync);
  observer.observe(root, { attributes: true, attributeFilter: [APP_FORM_ATTR] });
  void env
    .subscribeGeometry(onGeometryChange)
    .then((unlisten) => {
      if (disposed) unlisten();
      else unlistenGeometry = unlisten;
    })
    .catch(NOOP);
  sync();
  refreshExpanded();

  return () => {
    disposed = true;
    observer.disconnect();
    if (frame) env.cancelFrame(frame);
    if (settleTimer) clearTimeout(settleTimer);
    unlistenGeometry?.();
    root.removeAttribute(WINDOW_CORNERS_ATTR);
  };
}
