/**
 * 主窗口反复「最小化 → 恢复」后仍存活（最小化即闪退的回归用例）。
 *
 * 背景：主窗口无边框 + 透明 + 阴影。最小化时 tao 在 `WM_NCCALCSIZE` 里从很小的最小化矩形
 * 扣掉阴影 inset，client rect 宽度变负；`inner_size` 把它 `as u32` 成 ~42 亿，
 * tauri-runtime-wry 的 `draw_surface` 在主线程 unwrap softbuffer 的 `SizeOutOfRange`，整个
 * 程序退出。修复在 `src-tauri/vendor/tao`（`util::apply_client_insets` / `util::rect_extent`，
 * 登记见 `src-tauri/vendor/README.md`）。
 *
 * 做法：
 *   - 最小化走标题栏最小化按钮同一条宿主命令 `window_minimize`；
 *   - 主 WebView 没有 `core:window:allow-unminimize`，不为测试加权限或钩子，恢复改用
 *     `window_toggle_maximize`：最大化会把最小化的窗口还原出来，再按初始状态切回；
 *   - 最小化期间停留 `MINIMIZED_DWELL_MS`，让重绘（`draw_surface`）真正跑到；
 *   - 最小化期间读 `inner_size` / `outer_size`：修复后宽高不会超过 i32 上限（回绕值是 ~42 亿）；
 *   - 每轮恢复后确认窗口不再最小化、主壳层锚点仍在。进程退出时后续 WebDriver 命令会直接失败。
 *
 * 不做的：不模拟 Win+D（会影响整台测试机的桌面）；不校验最小化期间的具体尺寸（随 DPI 变化）。
 *
 * 运行：`npm run test:e2e:minimize`（需要 P10_E2E_USERNAME / P10_E2E_PASSWORD，见 e2e/README.md）。
 */
import { ensureLoggedInAndAtMainShell } from "../helpers/login.mjs";
import { SELECTOR } from "../helpers/selectors.mjs";

const MAIN_LABEL = "main";
/** 宿主命令名与 `src/platform/commands.ts` 的 CMD 同值。 */
const CMD = {
  MINIMIZE: "window_minimize",
  TOGGLE_MAXIMIZE: "window_toggle_maximize",
  IS_MAXIMIZED: "window_is_maximized",
};
/** Tauri 内置窗口插件命令（`core:window:default` 已放通，只读）。 */
const WINDOW_PLUGIN = {
  IS_MINIMIZED: "plugin:window|is_minimized",
  INNER_SIZE: "plugin:window|inner_size",
  OUTER_SIZE: "plugin:window|outer_size",
};

const MINIMIZE_CYCLES = 5;
const MINIMIZED_DWELL_MS = 1_500;
const STATE_TIMEOUT_MS = 10_000;
/** 负宽度 `as u32` 回绕后一定大于它。 */
const I32_MAX = 0x7fff_ffff;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** 在 WebView 里调宿主命令；失败时把错误带回 Node 侧抛出。 */
async function invoke(cmd, args) {
  const result = await browser.executeAsync(
    (command, payload, done) => {
      const internals = window.__TAURI_INTERNALS__;
      if (!internals?.invoke) {
        done({
          ok: false,
          error: "window.__TAURI_INTERNALS__.invoke 不存在（不是 Tauri WebView？）",
        });
        return;
      }
      internals
        .invoke(command, payload)
        .then((value) => done({ ok: true, value }))
        .catch((error) => done({ ok: false, error: JSON.stringify(error) }));
    },
    cmd,
    args ?? {},
  );
  if (!result.ok) throw new Error(`宿主命令 ${cmd} 失败：${result.error}`);
  return result.value;
}

const isMinimized = () => invoke(WINDOW_PLUGIN.IS_MINIMIZED, { label: MAIN_LABEL });
const isMaximized = () => invoke(CMD.IS_MAXIMIZED);

async function waitForMinimized(expected, cycle) {
  await browser.waitUntil(async () => (await isMinimized()) === expected, {
    timeout: STATE_TIMEOUT_MS,
    interval: 200,
    timeoutMsg: `第 ${cycle} 轮：主窗口 ${STATE_TIMEOUT_MS}ms 内没有${expected ? "最小化" : "恢复"}`,
  });
}

async function waitForMaximized(expected, cycle) {
  await browser.waitUntil(async () => (await isMaximized()) === expected, {
    timeout: STATE_TIMEOUT_MS,
    interval: 200,
    timeoutMsg: `第 ${cycle} 轮：主窗口 ${STATE_TIMEOUT_MS}ms 内没有${expected ? "最大化" : "还原"}`,
  });
}

async function assertSaneSize(cmd, cycle) {
  const size = await invoke(cmd, { label: MAIN_LABEL });
  assert(
    Number.isInteger(size?.width) && Number.isInteger(size?.height),
    `第 ${cycle} 轮：${cmd} 返回值异常：${JSON.stringify(size)}`,
  );
  assert(
    size.width <= I32_MAX && size.height <= I32_MAX,
    `第 ${cycle} 轮：最小化期间 ${cmd} 回绕成超大值（负宽高 as u32）：${JSON.stringify(size)}`,
  );
}

/** 从最小化恢复到 `targetMaximized` 描述的状态。 */
async function restore(targetMaximized, cycle) {
  await invoke(CMD.TOGGLE_MAXIMIZE);
  await waitForMinimized(false, cycle);
  await waitForMaximized(true, cycle);
  if (!targetMaximized) {
    await invoke(CMD.TOGGLE_MAXIMIZE);
    await waitForMaximized(false, cycle);
  }
}

async function assertMainShellAlive(cycle) {
  const ready = await browser.execute(() => document.readyState);
  assert(ready === "complete", `第 ${cycle} 轮：恢复后页面 readyState=${ready}`);
  const anchor = await browser.$(SELECTOR.mainShellButton);
  await anchor.waitForExist({
    timeout: STATE_TIMEOUT_MS,
    timeoutMsg: `第 ${cycle} 轮：恢复后主壳层锚点 ${SELECTOR.mainShellButton} 不见了`,
  });
}

describe("主窗口最小化 → 恢复", () => {
  before(async () => {
    await ensureLoggedInAndAtMainShell(browser);
  });

  it(`连续 ${MINIMIZE_CYCLES} 次最小化再恢复，主窗口仍存活`, async () => {
    const initiallyMaximized = await isMaximized();
    for (let cycle = 1; cycle <= MINIMIZE_CYCLES; cycle += 1) {
      await invoke(CMD.MINIMIZE);
      await waitForMinimized(true, cycle);
      await browser.pause(MINIMIZED_DWELL_MS);
      await assertSaneSize(WINDOW_PLUGIN.INNER_SIZE, cycle);
      await assertSaneSize(WINDOW_PLUGIN.OUTER_SIZE, cycle);

      await restore(initiallyMaximized, cycle);
      await assertMainShellAlive(cycle);
    }
    assert(!(await isMinimized()), "结束时主窗口仍处于最小化");
  });
});
