/**
 * DOCX 端到端共享 helper：把夹具写到项目目录、打开到内置编辑器、切修订视图、修订模式改字、
 * 点接受 / 拒绝 / 撤销 / 重做，并在 Node 侧解包校验落盘内容。
 *
 * 与 PPTX 一样不加任何产品侧测试钩子：夹具由 Node 直接写文件（docx 没有「新建」宿主命令），
 * 其余全部走用户看得见的控件。断言以落盘的 zip 为准，界面只作辅证。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { COMMENTS_PART, DOCUMENT_PART, buildDocxPackage, readDocxPart } from "./docx-fixture.mjs";
import { closeEditorTab, openInBuiltinEditor, resolveFixtureDir } from "./office.mjs";
import { DOCX_E2E, OFFICE_E2E, SELECTOR, xpathLiteral } from "./selectors.mjs";

const ACTION_TIMEOUT_MS = 30_000;
const UI_TIMEOUT_MS = 10_000;
/** 排版用的零宽定位点不算文字；不换行空格按普通空格比。 */
const INVISIBLE_CHARS = /[\u200B\u2060\uFEFF]/g;
const NBSP = /\u00A0/g;

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function assertEqual(actual, expected, what) {
  if (actual !== expected) {
    throw new Error(`${what}：应为 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

/** 在当前项目根目录写一份夹具 docx，返回路径；调用方在 after 里用 removeDocxFixture 收尾。 */
export async function writeDocxFixture(browser, spec, tag) {
  const dir = await resolveFixtureDir(browser);
  const file = path.join(dir, `${DOCX_E2E.FIXTURE_PREFIX}${tag}-${Date.now()}.docx`);
  fs.writeFileSync(file, await buildDocxPackage(spec));
  return file;
}

/** 关掉夹具的编辑器标签并删文件。用例中途失败时标签可能没开或关不掉，不影响删文件。 */
export async function removeDocxFixture(browser, file) {
  if (!file) return;
  try {
    await closeEditorTab(browser, file);
  } catch {
    // 标签不在，或带着未保存修改弹了确认框：留给下一次启动，不在这里处理。
  }
  fs.rmSync(file, { force: true });
}

export function fileSha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/**
 * 落盘文件里的 word/document.xml。
 * 保存瞬间可能读到写了一半的文件，读不出来按空串算，由调用方轮询重读。
 */
export async function readDocumentXml(file) {
  try {
    return (await readDocxPart(fs.readFileSync(file), DOCUMENT_PART)) ?? "";
  } catch {
    return "";
  }
}

/** XML 里某个元素的开始标签个数；`w:ins` 不会把 `w:insideH` 算进去，`w:del` 不会把 `w:delText` 算进去。 */
export function countTag(xml, tag) {
  return (xml.match(new RegExp(`<${tag}\\b`, "g")) ?? []).length;
}

/** document.xml 里每处插入修订（w:ins）包住的文字。 */
export function insertedTexts(xml) {
  return Array.from(xml.matchAll(/<w:ins\b[^>]*>([\s\S]*?)<\/w:ins>/g), (match) =>
    match[1].replace(/<[^>]+>/g, ""),
  );
}

/** 落盘文件里的批注条数（没有批注部件算 0）。 */
export async function countComments(file) {
  const xml = (await readDocxPart(fs.readFileSync(file), COMMENTS_PART)) ?? "";
  return countTag(xml, "w:comment");
}

/** 等到落盘文件的 SHA-256 等于 expected（撤销 / 重做把记录的字节原样写回）。 */
export async function waitForFileHash(browser, file, expected, timeoutMsg) {
  await browser.waitUntil(
    () => {
      try {
        return fileSha256(file) === expected;
      } catch {
        return false;
      }
    },
    { timeout: ACTION_TIMEOUT_MS, timeoutMsg },
  );
}

/** 等到落盘的 document.xml 满足条件，返回满足时的内容。 */
export async function waitForDocumentXml(browser, file, predicate, timeoutMsg) {
  let xml = "";
  await browser.waitUntil(
    async () => {
      xml = await readDocumentXml(file);
      return xml !== "" && predicate(xml);
    },
    { timeout: ACTION_TIMEOUT_MS, timeoutMsg },
  );
  return xml;
}

/** 右键对话里的路径打开 docx，等纸面渲染出来。 */
export async function openDocx(browser, file) {
  await openInBuiltinEditor(browser, file, SELECTOR.docxPage);
}

/** 选择器命中的元素个数（几百个元素时比逐个取元素句柄快得多）。 */
export async function countOf(browser, selector) {
  return browser.execute((css) => document.querySelectorAll(css).length, selector);
}

/** 等到纸面页数等于 expected；大文档分页要一点时间。 */
export async function waitForPageCount(browser, expected, timeout) {
  let pages = 0;
  try {
    await browser.waitUntil(
      async () => {
        pages = await countOf(browser, SELECTOR.docxPage);
        return pages === expected;
      },
      { timeout },
    );
  } catch {
    throw new Error(`纸面页数应为 ${expected}，${timeout / 1000}s 后是 ${pages}`);
  }
}

/** 选择器命中的全部元素的文字（去掉零宽定位点，不换行空格按普通空格算）。 */
export async function textsOf(browser, selector) {
  const texts = await browser.execute(
    (css) => Array.from(document.querySelectorAll(css)).map((el) => el.textContent ?? ""),
    selector,
  );
  return texts.map((text) => text.replace(INVISIBLE_CHARS, "").replace(NBSP, " "));
}

/** 段落当前显示的文字；纸面里没有这个段落返回 null。 */
export async function paragraphText(browser, id) {
  const [text] = await textsOf(browser, SELECTOR.docxParagraph(id));
  return text ?? null;
}

/** 等段落显示的文字满足条件，返回当时的文字。 */
export async function waitForParagraphText(browser, id, predicate, timeoutMsg) {
  let text = null;
  try {
    await browser.waitUntil(
      async () => {
        text = await paragraphText(browser, id);
        return text !== null && predicate(text);
      },
      { timeout: ACTION_TIMEOUT_MS },
    );
  } catch {
    throw new Error(`${timeoutMsg}（段落 ${id} 当前显示：${JSON.stringify(text)}）`);
  }
  return text;
}

/** 切修订视图（带标记 / 最终版 / 原始版），等单选项变成选中。 */
export async function setReviewView(browser, label) {
  const groupLabel = xpathLiteral(DOCX_E2E.VIEW_GROUP_LABEL);
  const radio = await browser.$(
    `//*[@data-office-editor]//*[@role="radiogroup"][@aria-label=${groupLabel}]` +
      `//*[@role="radio"][normalize-space(.)=${xpathLiteral(label)}]`,
  );
  await radio.waitForExist({
    timeout: UI_TIMEOUT_MS,
    timeoutMsg: `工具栏没有修订视图「${label}」`,
  });
  await radio.click();
  await browser.waitUntil(async () => (await radio.getAttribute("aria-checked")) === "true", {
    timeout: UI_TIMEOUT_MS,
    timeoutMsg: `修订视图没有切到「${label}」`,
  });
}

/** 打开 / 关闭修订模式。 */
export async function setRevisionMode(browser, on) {
  const toggle = await browser.$(SELECTOR.docxRevisionModeSwitch);
  await toggle.waitForExist({ timeout: UI_TIMEOUT_MS, timeoutMsg: "工具栏没有修订模式开关" });
  const expected = on ? "true" : "false";
  if ((await toggle.getAttribute("aria-checked")) !== expected) await toggle.click();
  await browser.waitUntil(async () => (await toggle.getAttribute("aria-checked")) === expected, {
    timeout: UI_TIMEOUT_MS,
    timeoutMsg: `修订模式没有切到${on ? "开" : "关"}`,
  });
}

/** 双击段落进入编辑，在末尾补一段字（仍在编辑中，失焦或 Ctrl+S 时才提交）。 */
export async function appendToParagraph(browser, id, text) {
  const paragraph = await browser.$(SELECTOR.docxParagraph(id));
  await paragraph.waitForExist({ timeout: UI_TIMEOUT_MS, timeoutMsg: `纸面里没有段落 ${id}` });
  await paragraph.scrollIntoView({ block: "center" });
  await paragraph.doubleClick();
  // 每轮重新查一次：进入编辑会重排这一段，不拿双击前的那个节点去问。
  const isEditing = async () =>
    (await browser.$(SELECTOR.docxParagraph(id)).getAttribute("contenteditable")) === "true";
  await browser.waitUntil(isEditing, {
    timeout: UI_TIMEOUT_MS,
    timeoutMsg: `双击后段落 ${id} 没有进入编辑（只读段落？）`,
  });
  // 进入编辑时光标已放在段末；再按一次 Ctrl+End，不依赖双击选中了哪个词。
  await browser.keys(["Control", "End"]);
  await browser.keys(text);
}

/**
 * 保存按钮处于「没有未保存修改、也不在保存中」：禁用，且文字是「保存」而不是「保存中…」。
 * 保存中按钮同样是禁用的，只看禁用会在保存还没收尾时就往下走，紧接着的撤销会被忽略。
 */
async function saveButtonIdle(browser) {
  const button = await browser.$(SELECTOR.officeSaveButton);
  if (!(await button.isExisting()) || (await button.isEnabled())) return false;
  return (await button.getText()).trim() === (await button.getAttribute("aria-label"));
}

/** Ctrl+S 后等到落盘的 document.xml 满足条件，且保存已经收尾（没有未保存修改）。 */
export async function saveDocxWithShortcut(browser, file, predicate, what) {
  await browser.keys(["Control", OFFICE_E2E.SAVE_SHORTCUT_KEY]);
  let xml = "";
  await browser.waitUntil(
    async () => {
      xml = await readDocumentXml(file);
      return xml !== "" && predicate(xml) && (await saveButtonIdle(browser));
    },
    {
      timeout: ACTION_TIMEOUT_MS,
      timeoutMsg: `Ctrl+S 后${what}，或保存按钮仍可点（保存失败）`,
    },
  );
  return xml;
}

/** 写入类操作（撤销、重做、接受、拒绝）结束后，编辑器不应留有未保存修改。 */
export async function waitForClean(browser, what) {
  await browser.waitUntil(() => saveButtonIdle(browser), {
    timeout: ACTION_TIMEOUT_MS,
    timeoutMsg: `${what}后保存按钮仍可点（还有未保存修改）`,
  });
}

/** 点编辑器工具栏里文字或 aria-label 是 label 的按钮（撤销、重做、全部接受、下一处修订……）。 */
export async function clickEditorButton(browser, label) {
  const name = xpathLiteral(label);
  const button = await browser.$(
    `//*[@data-office-editor]//button[normalize-space(.)=${name} or @aria-label=${name}]`,
  );
  await button.waitForExist({ timeout: UI_TIMEOUT_MS, timeoutMsg: `工具栏没有「${label}」按钮` });
  await button.waitForEnabled({
    timeout: ACTION_TIMEOUT_MS,
    timeoutMsg: `「${label}」按钮一直不可点`,
  });
  await button.click();
}

/** 点正文里的一处修订，在弹出的框里点「接受」或「拒绝」。 */
export async function actOnRevision(browser, revisionSelector, label) {
  const revision = await browser.$(revisionSelector);
  await revision.waitForExist({
    timeout: UI_TIMEOUT_MS,
    timeoutMsg: `找不到修订：${revisionSelector}`,
  });
  await revision.scrollIntoView({ block: "center" });
  await revision.click();
  const action = await browser.$(
    `//*[@data-docx-revision-popover]//button[normalize-space(.)=${xpathLiteral(label)}]`,
  );
  await action.waitForExist({
    timeout: UI_TIMEOUT_MS,
    timeoutMsg: "点修订后没有弹出接受 / 拒绝框",
  });
  await action.click();
}

/** 点「全部接受」并在确认框里确认。 */
export async function acceptAllRevisions(browser) {
  await clickEditorButton(browser, DOCX_E2E.ACCEPT_ALL);
  // 确认框挂在 body 下（ModalShell），确认按钮的文字和工具栏按钮相同，按所在容器区分。
  const confirm = await browser.$(
    `//*[@role="dialog"][@aria-modal="true"]` +
      `//button[normalize-space(.)=${xpathLiteral(DOCX_E2E.ACCEPT_ALL)}]`,
  );
  await confirm.waitForExist({
    timeout: UI_TIMEOUT_MS,
    timeoutMsg: "点「全部接受」后没有弹出确认框",
  });
  await confirm.click();
}
