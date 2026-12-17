/**
 * Office E2E 共享 helper（0.4.5 任务四十五 范围 6）：在真机 WebView 里调宿主命令造 pptx、
 * 经对话资源右键菜单打开到内置编辑器、关闭标签，并在 Node 侧解包校验落盘内容。
 *
 * 不新增任何产品侧测试钩子：造文件走 `office_create_pptx`（与 Agent 新建 PPT 同一条
 * 宿主路径，受 fs_guard 约束），打开走用户可见的「内置编辑器」菜单项。
 */
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { OFFICE_E2E, SELECTOR, cssAttrValue, xpathLiteral } from "./selectors.mjs";

/** 宿主命令名与 `src/platform/commands.ts` 的 CMD 同值。 */
export const OFFICE_E2E_CMD = {
  WORKSPACE_GET_STATE: "workspace_get_state",
  OFFICE_CREATE_PPTX: "office_create_pptx",
  OFFICE_VERSION_LIST_ALL: "office_version_list_all",
};

const OPEN_TIMEOUT_MS = 30_000;
const SAVE_TIMEOUT_MS = 30_000;
const STREAM_TIMEOUT_MS = 15_000;
const MENU_TIMEOUT_MS = 10_000;
const FIRST_SLIDE_XML = "ppt/slides/slide1.xml";

/** 在 WebView 里调宿主命令；命令失败时把错误带回 Node 侧抛出。 */
export async function tauriInvoke(browser, cmd, args) {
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

/** fs_guard 放行的目录：当前项目，没有时退回项目主目录。 */
export async function resolveFixtureDir(browser) {
  const state = await tauriInvoke(browser, OFFICE_E2E_CMD.WORKSPACE_GET_STATE);
  const dir = state?.active_workspace?.path ?? state?.projects_home ?? null;
  if (!dir) throw new Error("没有当前项目也没有项目主目录，无法放置 Office E2E 夹具文件。");
  return dir;
}

export async function createPptxFixture(browser, title) {
  const dir = await resolveFixtureDir(browser);
  const file = path.join(dir, `${OFFICE_E2E.FIXTURE_PREFIX}${Date.now()}.pptx`);
  await tauriInvoke(browser, OFFICE_E2E_CMD.OFFICE_CREATE_PPTX, {
    request: { path: file, title, thread_id: null, action_name: null },
  });
  if (!fs.existsSync(file)) throw new Error(`office_create_pptx 返回成功但文件不存在：${file}`);
  return file;
}

/** 第一页幻灯片 XML（解包 pptx），用于确认改动真的写进了文件。 */
export async function readFirstSlideXml(file) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const slide = zip.file(FIRST_SLIDE_XML);
  if (!slide) throw new Error(`${file} 里没有 ${FIRST_SLIDE_XML}`);
  return slide.async("string");
}

/** 把路径发到对话里，作为右键打开的入口（只发一次，之后重复使用这条消息）。 */
export async function postPathMessage(browser, file) {
  const composer = await browser.$(SELECTOR.composerEditable);
  await composer.click();
  await browser.keys(file);
  const send = await browser.$(SELECTOR.sendButton);
  await send.waitForEnabled({ timeout: MENU_TIMEOUT_MS });
  await send.click();
  await browser.waitUntil(
    async () => !(await (await browser.$(SELECTOR.stopButton)).isExisting()),
    {
      timeout: STREAM_TIMEOUT_MS,
      timeoutMsg: "发送夹具路径后对话未在时限内结束流式状态",
    },
  );
}

/** 对话里指向该文件的元素：附件标签优先，其次是正文里的裸路径文本。 */
async function findPathElement(browser, file) {
  const chip = await browser.$(`[data-file-path="${cssAttrValue(file)}"]`);
  if (await chip.isExisting()) return chip;
  const text = await browser.$$(`//*[contains(text(), ${xpathLiteral(file)})]`);
  if (text.length === 0) throw new Error(`对话里找不到夹具路径：${file}`);
  return text[text.length - 1];
}

/**
 * 右键对话里的路径 →「内置编辑器」，等 Office 编辑器挂载并解析完。
 * readySelector：解析完才会出现的元素，默认是 PPTX 的文本 run；DOCX 传纸面的选择器。
 */
export async function openInBuiltinEditor(browser, file, readySelector = SELECTOR.officeEditorRun) {
  const target = await findPathElement(browser, file);
  await target.scrollIntoView();
  await target.click({ button: "right" });
  const menu = await browser.$(SELECTOR.resourceContextMenu);
  await menu.waitForExist({ timeout: MENU_TIMEOUT_MS });
  const label = xpathLiteral(OFFICE_E2E.OPEN_BUILTIN_LABEL);
  const item = await menu.$(`.//*[@role="menuitem"][contains(normalize-space(.), ${label})]`);
  await item.waitForExist({ timeout: MENU_TIMEOUT_MS, timeoutMsg: "资源菜单没有「内置编辑器」项" });
  await item.click();
  const ready = await browser.$(readySelector);
  await ready.waitForExist({
    timeout: OPEN_TIMEOUT_MS,
    timeoutMsg: `Office 编辑器未在时限内渲染出内容（${readySelector}）`,
  });
}

/** 编辑器里所有文本 run 拼起来的文本。 */
export async function officeEditorText(browser) {
  return browser.execute((selector) => {
    return Array.from(document.querySelectorAll(selector))
      .map((el) => el.textContent ?? "")
      .join("\n");
  }, SELECTOR.officeEditorRun);
}

/** 点进含 `text` 的段落，整段替换成 `next`（仍在编辑中，失焦或 Ctrl+S 时才提交）。 */
export async function replaceParagraphText(browser, text, next) {
  const run = await browser.$(
    `//*[@data-office-editor]//*[@data-run-id][contains(normalize-space(.), ${xpathLiteral(text)})]`,
  );
  await run.waitForExist({ timeout: OPEN_TIMEOUT_MS, timeoutMsg: `编辑器里找不到文本「${text}」` });
  await run.click();
  await browser.keys(["Control", "a"]);
  await browser.keys(next);
}

/**
 * Ctrl+S 后等到「文件里已有 `expectedText`」且保存按钮回到禁用态（无未保存修改）。
 *
 * 只看按钮不够：Ctrl+S 先让段落失焦提交，提交前按钮本来就是禁用的。
 */
export async function saveWithShortcut(browser, file, expectedText) {
  await browser.keys(["Control", OFFICE_E2E.SAVE_SHORTCUT_KEY]);
  const button = await browser.$(SELECTOR.officeSaveButton);
  await browser.waitUntil(
    async () =>
      (await readFirstSlideXml(file)).includes(expectedText) && !(await button.isEnabled()),
    {
      timeout: SAVE_TIMEOUT_MS,
      timeoutMsg: "Ctrl+S 后文件没有写入新内容，或保存按钮仍可点（保存失败）",
    },
  );
}

/** 关闭该文件的编辑器标签（不经确认框：调用前应已保存）。 */
export async function closeEditorTab(browser, file) {
  const closed = await browser.execute(
    (tabSelector, closeSelector) => {
      const button = document.querySelector(tabSelector)?.querySelector(closeSelector);
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    },
    SELECTOR.workspaceTab(file),
    SELECTOR.workspaceTabClose,
  );
  if (!closed) throw new Error(`找不到文件标签的关闭按钮：${file}`);
  await browser.waitUntil(
    async () => !(await (await browser.$(SELECTOR.workspaceTab(file))).isExisting()),
    {
      timeout: MENU_TIMEOUT_MS,
      timeoutMsg: "关闭后文件标签仍在（可能弹出了未保存确认框）",
    },
  );
}
