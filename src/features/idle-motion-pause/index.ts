/**
 * Linux 空闲暂停装饰动画：窗口里 60 秒没有键鼠输入、页面不可见或窗口失去原生焦点时，
 * 在 `<html>` 上挂暂停开关，`idleMotionPause.css` 据此停掉三处纯装饰的无限动画
 * （按钮形态的光球、产物入口红点、示例卡展开箭头）；三个条件都消失立刻撤掉。
 *
 * - 只在 Linux 上装：WebKitGTK 下常驻的无限动画让页面每帧都在出图，长时间挂着没人用也占 CPU；
 *   Windows / macOS 直接返回，不挂监听、不订阅焦点、不写属性。
 * - 焦点只认 `platform/windowFocus.ts` 的原生窗口事件（DOM `blur` 在宿主窗口失活时不可靠）；
 *   订阅结果回来前、订阅失败都按「有焦点」算，宁可多播动画也不误停。
 * - 输入处理只记时间戳：`pointermove` 一秒能来上百次，不能每次重建定时器。同一时刻最多一个
 *   定时器，到点再看离上次输入还差多久，不够就按差值续等；进入空闲后不留定时器，等下次输入再起。
 * - 坐标没变的 `pointermove` 不算输入：WebKitGTK 在指针下的画面变化后（比如光球在转）会补发
 *   坐标不变的合成事件，照单全收的话指针停在页面上就永远进不了空闲（12-09 p0464c 验收）。
 */
import { isLinuxHost } from "../../platform/hostPlatform";
import { subscribeWindowFocus } from "../../platform/windowFocus";
import {
  IDLE_MOTION_ATTR,
  IDLE_MOTION_IDLE_MS,
  IDLE_MOTION_INPUT_EVENTS,
  IDLE_MOTION_LISTENER_OPTIONS,
  IDLE_MOTION_PAUSED,
  IDLE_MOTION_POINTER_MOVE,
  IDLE_MOTION_VISIBILITY_EVENT,
  IDLE_MOTION_VISIBLE_STATE,
} from "./constants";
import "./idleMotionPause.css";

const NOOP = (): void => {};

/** 整个页面生命周期调用一次（`main.tsx`）；返回的卸载函数只供测试复原现场。 */
export function installIdleMotionPause(): () => void {
  if (!isLinuxHost()) return NOOP;
  if (typeof window === "undefined" || typeof document === "undefined") return NOOP;

  const root = document.documentElement;
  let disposed = false;
  let idle = false;
  let hidden = document.visibilityState !== IDLE_MOTION_VISIBLE_STATE;
  let blurred = false;
  let applied = false;
  let lastInputAt = Date.now();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribeFocus: (() => void) | undefined;

  // 只在开关真的翻转时碰 DOM：同值的 setAttribute 也会触发属性变更与样式失效。
  const apply = (): void => {
    if (disposed) return;
    const paused = idle || hidden || blurred;
    if (paused === applied) return;
    applied = paused;
    if (paused) root.setAttribute(IDLE_MOTION_ATTR, IDLE_MOTION_PAUSED);
    else root.removeAttribute(IDLE_MOTION_ATTR);
  };

  const armIdleTimer = (delayMs: number): void => {
    idleTimer = setTimeout(onIdleTimer, delayMs);
  };

  function onIdleTimer(): void {
    idleTimer = undefined;
    if (disposed) return;
    // 系统时钟往回拨时差值会超过一整段空闲时长，封顶免得一等就是很久。
    const remainingMs = Math.min(
      IDLE_MOTION_IDLE_MS - (Date.now() - lastInputAt),
      IDLE_MOTION_IDLE_MS,
    );
    if (remainingMs > 0) {
      armIdleTimer(remainingMs);
      return;
    }
    idle = true;
    apply();
  }

  let lastPointer: { x: number; y: number } | undefined;
  const pointerStayed = (event: Event): boolean => {
    if (event.type !== IDLE_MOTION_POINTER_MOVE) return false;
    const { screenX, screenY } = event as PointerEvent;
    if (typeof screenX !== "number" || typeof screenY !== "number") return false;
    const stayed =
      lastPointer !== undefined && lastPointer.x === screenX && lastPointer.y === screenY;
    lastPointer = { x: screenX, y: screenY };
    return stayed;
  };

  const onInput = (event: Event): void => {
    if (pointerStayed(event)) return;
    lastInputAt = Date.now();
    if (!idle) return;
    idle = false;
    armIdleTimer(IDLE_MOTION_IDLE_MS);
    apply();
  };

  const onVisibilityChange = (): void => {
    hidden = document.visibilityState !== IDLE_MOTION_VISIBLE_STATE;
    apply();
  };

  for (const type of IDLE_MOTION_INPUT_EVENTS) {
    window.addEventListener(type, onInput, IDLE_MOTION_LISTENER_OPTIONS);
  }
  document.addEventListener(IDLE_MOTION_VISIBILITY_EVENT, onVisibilityChange);
  armIdleTimer(IDLE_MOTION_IDLE_MS);
  apply();

  void subscribeWindowFocus((focused) => {
    if (disposed) return;
    blurred = !focused;
    apply();
  })
    .then((unsubscribe) => {
      if (disposed) unsubscribe();
      else unsubscribeFocus = unsubscribe;
    })
    .catch(NOOP);

  return () => {
    if (disposed) return;
    disposed = true;
    for (const type of IDLE_MOTION_INPUT_EVENTS) {
      window.removeEventListener(type, onInput, IDLE_MOTION_LISTENER_OPTIONS);
    }
    document.removeEventListener(IDLE_MOTION_VISIBILITY_EVENT, onVisibilityChange);
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = undefined;
    unsubscribeFocus?.();
    unsubscribeFocus = undefined;
    root.removeAttribute(IDLE_MOTION_ATTR);
  };
}
