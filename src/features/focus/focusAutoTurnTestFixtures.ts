/** `focusAutoTurn.test.ts` 用的盯梢：一扇窗（带裁切）、一块显示器、一块系统弹框选的屏。 */
import type { FocusWatch } from "./focusStore";
import { displayCandidate, portalCandidate, windowCandidate } from "./focusTargets";

export const windowWatch: FocusWatch = {
  watchId: "w-win",
  candidate: windowCandidate({
    hwnd: 11,
    title: "WeChat",
    process_name: "Weixin.exe",
    pid: 1,
    width: 800,
    height: 600,
    minimized: false,
  }),
  regions: { crop: { x: 0, y: 0.5, width: 1, height: 0.5 }, masks: [] },
  stopped: null,
  lastChangeAt: null,
};
export const displayWatch: FocusWatch = {
  watchId: "w-disp",
  candidate: displayCandidate({
    index: 0,
    x: 0,
    y: 0,
    width: 2560,
    height: 1440,
    scale_factor: 1,
    primary: true,
  }),
  regions: null,
  stopped: null,
  lastChangeAt: null,
};
export const portalWatch: FocusWatch = {
  watchId: "w-portal",
  candidate: portalCandidate({
    target: { kind: "portal", id: "p1" },
    kind: "monitor",
    width: 1920,
    height: 1080,
  }),
  regions: null,
  stopped: null,
  lastChangeAt: null,
};
