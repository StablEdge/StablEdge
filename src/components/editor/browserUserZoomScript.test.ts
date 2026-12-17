/**
 * 内嵌浏览器页内用户缩放（ISSUE-0075 / 0053「画面太小」）的行为回归。
 *
 * 从宿主源码取出 `user_zoom.rs` 的注入脚本与 `helpers.rs` 的 fit 脚本，在桩 window /
 * document 上执行：Ctrl+滚轮、Ctrl+= / - / 0 改用户倍率，fit 脚本把倍率乘进最终 scale。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const USER_ZOOM_RS = "src-tauri/src/commands/browser_tab/user_zoom.rs";
const HELPERS_RS = "src-tauri/src/commands/browser_tab/helpers.rs";

type Listener = (event: FakeEvent) => void;

interface FakeEvent {
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  key?: string;
  deltaY?: number;
  deltaMode?: number;
  defaultPrevented: boolean;
  preventDefault: () => void;
}

interface FakeWindow {
  top?: FakeWindow;
  innerWidth: number;
  innerHeight: number;
  __stabledgeUserZoom?: number;
  __stabledgeFit?: () => void;
  addEventListener: (type: string, fn: Listener) => void;
  sessionStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

function rustConst(file: string, name: string): string {
  const source = readFileSync(resolve(file), "utf8");
  const match = source.match(new RegExp(`const ${name}: f64 = ([0-9.]+);`));
  if (!match) throw new Error(`${name} not found in ${file}`);
  return match[1];
}

function userZoomScript(): string {
  const source = readFileSync(resolve(USER_ZOOM_RS), "utf8");
  const match = source.match(/BROWSER_USER_ZOOM_SCRIPT_TEMPLATE: &str = r#"([\s\S]*?)"#;/);
  if (!match) throw new Error(`template not found in ${USER_ZOOM_RS}`);
  // 与 Rust `f64::to_string` 一致：3.0 → "3"、100.0 → "100"。
  const num = (name: string) => String(Number(rustConst(USER_ZOOM_RS, name)));
  return match[1]
    .replace("__MIN__", num("BROWSER_USER_ZOOM_MIN"))
    .replace("__MAX__", num("BROWSER_USER_ZOOM_MAX"))
    .replace("__STEP__", num("BROWSER_USER_ZOOM_STEP"))
    .replace("__WHEEL_PX__", num("BROWSER_USER_ZOOM_WHEEL_PX"));
}

function fitScript(factor: number): string {
  const source = readFileSync(resolve(HELPERS_RS), "utf8");
  const match = source.match(/fn browser_fit_zoom_script[\s\S]*?r#"([\s\S]*?)"#/);
  if (!match) throw new Error(`fit script not found in ${HELPERS_RS}`);
  return match[1].replace("{factor}", String(factor)).replaceAll("{{", "{").replaceAll("}}", "}");
}

function makeWindow(saved?: string) {
  const listeners: Record<string, Listener[]> = {};
  const store = new Map<string, string>(saved ? [["__stabledge_user_zoom", saved]] : []);
  const fitCalls: number[] = [];
  const win: FakeWindow = {
    innerWidth: 800,
    innerHeight: 600,
    addEventListener: (type, fn) => {
      (listeners[type] ??= []).push(fn);
    },
    sessionStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => void store.set(key, value),
      removeItem: (key) => void store.delete(key),
    },
  };
  win.top = win;
  win.__stabledgeFit = () => fitCalls.push(win.__stabledgeUserZoom ?? 1);
  new Function("window", userZoomScript())(win);
  const fire = (type: string, init: Omit<FakeEvent, "defaultPrevented" | "preventDefault">) => {
    const event: FakeEvent = {
      ...init,
      defaultPrevented: false,
      preventDefault() {
        event.defaultPrevented = true;
      },
    };
    for (const fn of listeners[type] ?? []) fn(event);
    return event;
  };
  return { win, store, fitCalls, fire };
}

function fakeNode(scrollWidth: number) {
  const props = new Map<string, string>();
  return {
    scrollWidth,
    offsetWidth: scrollWidth,
    clientWidth: scrollWidth,
    props,
    style: {
      setProperty: (name: string, value: string) => void props.set(name, value),
      removeProperty: (name: string) => void props.delete(name),
    },
  };
}

describe("browser user zoom script", () => {
  it("Ctrl+滚轮累计满一档才缩放，向上放大、向下缩小", () => {
    const { win, fire, fitCalls } = makeWindow();
    expect(win.__stabledgeUserZoom).toBe(1);
    const half = fire("wheel", { ctrlKey: true, deltaY: -50, deltaMode: 0 });
    expect(half.defaultPrevented).toBe(true);
    expect(win.__stabledgeUserZoom).toBe(1);
    fire("wheel", { ctrlKey: true, deltaY: -50, deltaMode: 0 });
    expect(win.__stabledgeUserZoom).toBe(1.1);
    fire("wheel", { ctrlKey: true, deltaY: 200, deltaMode: 0 });
    expect(win.__stabledgeUserZoom).toBe(0.9);
    expect(fitCalls).toEqual([1.1, 0.9]);
  });

  it("不带 Ctrl 或页面已自行处理的滚轮不接管", () => {
    const { win, fire } = makeWindow();
    const plain = fire("wheel", { deltaY: -300, deltaMode: 0 });
    expect(plain.defaultPrevented).toBe(false);
    expect(win.__stabledgeUserZoom).toBe(1);
  });

  it("Ctrl+= / Ctrl+- / Ctrl+0 调整并记入 sessionStorage，超出上下限被夹住", () => {
    const { win, fire, store } = makeWindow();
    fire("keydown", { ctrlKey: true, key: "=" });
    expect(win.__stabledgeUserZoom).toBe(1.1);
    expect(store.get("__stabledge_user_zoom")).toBe("1.1");
    for (let i = 0; i < 40; i += 1) fire("keydown", { ctrlKey: true, key: "+" });
    expect(win.__stabledgeUserZoom).toBe(Number(rustConst(USER_ZOOM_RS, "BROWSER_USER_ZOOM_MAX")));
    for (let i = 0; i < 60; i += 1) fire("keydown", { ctrlKey: true, key: "-" });
    expect(win.__stabledgeUserZoom).toBe(Number(rustConst(USER_ZOOM_RS, "BROWSER_USER_ZOOM_MIN")));
    fire("keydown", { ctrlKey: true, key: "0" });
    expect(win.__stabledgeUserZoom).toBe(1);
    expect(store.has("__stabledge_user_zoom")).toBe(false);
  });

  it("同源导航后从 sessionStorage 恢复倍率", () => {
    const { win } = makeWindow("1.5");
    expect(win.__stabledgeUserZoom).toBe(1.5);
  });

  it("fit 脚本把用户倍率乘进最终 scale；倍率回到 1 且无需适配时清掉样式", () => {
    const root = fakeNode(800);
    const body = fakeNode(800);
    const win: FakeWindow & { __stabledgeFitRequested?: number } = makeWindow().win;
    win.__stabledgeUserZoom = 1.5;
    const doc = { documentElement: root, body };
    new Function("window", "document", fitScript(1))(win, doc);
    expect(body.props.get("transform")).toBe("scale(1.5)");
    expect(win.__stabledgeFitRequested).toBe(1);

    win.__stabledgeUserZoom = 1;
    win.__stabledgeFit?.();
    expect(body.props.has("transform")).toBe(false);

    // 窄分栏（fit 0.8）× 用户 1.25 = 1：等于原样显示，不写样式。
    win.__stabledgeUserZoom = 1.25;
    new Function("window", "document", fitScript(0.8))(win, doc);
    expect(body.props.has("transform")).toBe(false);
  });
});
