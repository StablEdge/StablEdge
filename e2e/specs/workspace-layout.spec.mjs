/**
 * 工作区浮层 E2E：覆盖无需伪造插件会话、项目文件或 Host browser-tool 事件的真机路径。
 */
import { ensureLoggedInAndAtMainShell } from "../helpers/login.mjs";
import { SELECTOR } from "../helpers/selectors.mjs";

const URL_FIXTURE = "https://example.com/e2e-workspace-layout";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function pinAtViewportBottomRight(element) {
  await browser.execute((target) => {
    if (!(target instanceof HTMLElement)) throw new Error("missing viewport collision target");
    Object.assign(target.style, {
      position: "fixed",
      right: "1px",
      bottom: "1px",
      zIndex: "10000",
    });
  }, element);
}

async function assertInsideViewport(selector, label) {
  const bounds = await browser.execute((targetSelector) => {
    const target = document.querySelector(targetSelector);
    if (!(target instanceof HTMLElement)) return null;
    const rect = target.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: innerWidth,
      height: innerHeight,
    };
  }, selector);
  assert(bounds, `${label} 未渲染`);
  assert(
    bounds.left >= -1 &&
      bounds.top >= -1 &&
      bounds.right <= bounds.width + 1 &&
      bounds.bottom <= bounds.height + 1,
    `${label} 越出 viewport：${JSON.stringify(bounds)}`,
  );
}

describe("workspace layout E2E", () => {
  before(async () => {
    await ensureLoggedInAndAtMainShell(browser);
  });

  it("右下角上下文菜单与模型级联均保持在 viewport 内", async () => {
    const composer = await browser.$(SELECTOR.composerEditable);
    await composer.click();
    await browser.keys(URL_FIXTURE);
    const send = await browser.$(SELECTOR.sendButton);
    await send.waitForEnabled({ timeout: 10_000 });
    await send.click();
    await browser.waitUntil(
      async () => !(await (await browser.$(SELECTOR.stopButton)).isExisting()),
      {
        timeout: 10_000,
        timeoutMsg: "viewport 碰撞测试消息在 10s 内未结束流式状态",
      },
    );

    const urlText = await browser.$(`//span[normalize-space(.)="${URL_FIXTURE}"]`);
    await urlText.waitForExist({ timeout: 10_000 });
    await pinAtViewportBottomRight(urlText);
    await urlText.click({ button: "right" });
    const contextMenu = await browser.$(SELECTOR.resourceContextMenu);
    await contextMenu.waitForExist({ timeout: 5_000 });
    await assertInsideViewport(SELECTOR.resourceContextMenu, "资源上下文菜单");
    await browser.keys("Escape");

    const modelTrigger = await browser.$(SELECTOR.modelCascaderTrigger);
    await pinAtViewportBottomRight(modelTrigger);
    await modelTrigger.click();
    const modelPanel = await browser.$(SELECTOR.modelCascaderPanel);
    await modelPanel.waitForExist({ timeout: 5_000 });
    await assertInsideViewport(SELECTOR.modelCascaderPanel, "模型级联");
    await browser.keys("Escape");
  });
});
