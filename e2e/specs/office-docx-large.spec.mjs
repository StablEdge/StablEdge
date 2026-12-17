/**
 * DOCX 大文档端到端（0.4.5 docx 第 6 期）：打开一份 100 页、500 条批注（400 串 + 100 条回复）、
 * 20 处修订的文档，核对页数、页脚页码、批注栏；再在修订模式下改一处字并保存，核对批注一条不少。
 *
 * 页数由文档自己定死（每页第一段带「段前分页」），不依赖排版细节。用例不设性能门槛，
 * 只把「打开到分完页」「保存」两段耗时打到日志里，供人对比；超出时限按失败算。
 *
 * 夹具：`helpers/docx-fixture.mjs` 的 `largeReviewFixtureSpec()`，写到当前项目根目录，测试结束删除。
 *
 * 运行：`npm run test:e2e:docx`（需要 P10_E2E_USERNAME / P10_E2E_PASSWORD，见 e2e/README.md）。
 */
import { LARGE_FIXTURE, largeReviewFixtureSpec } from "../helpers/docx-fixture.mjs";
import { ensureLoggedInAndAtMainShell } from "../helpers/login.mjs";
import {
  appendToParagraph,
  assert,
  assertEqual,
  countComments,
  countOf,
  countTag,
  insertedTexts,
  openDocx,
  paragraphText,
  readDocumentXml,
  removeDocxFixture,
  saveDocxWithShortcut,
  setRevisionMode,
  textsOf,
  waitForPageCount,
  waitForParagraphText,
  writeDocxFixture,
} from "../helpers/office-docx.mjs";
import { postPathMessage } from "../helpers/office.mjs";
import { DOCX_E2E, SELECTOR } from "../helpers/selectors.mjs";

const L = LARGE_FIXTURE;
const FIRST_PARAGRAPH_ID = "p0";
/** 从打开到分完页、批注栏排完的时限。 */
const LAYOUT_TIMEOUT_MS = 120_000;

async function waitForThreadCount(expected, timeoutMsg) {
  await browser.waitUntil(
    async () => (await countOf(browser, SELECTOR.docxCommentThread)) === expected,
    { timeout: LAYOUT_TIMEOUT_MS, timeoutMsg },
  );
}

describe("Office docx large document E2E", () => {
  let fixture = null;

  before(async () => {
    await ensureLoggedInAndAtMainShell(browser);
    fixture = await writeDocxFixture(browser, largeReviewFixtureSpec(), "large");
    await postPathMessage(browser, fixture);
  });

  after(() => removeDocxFixture(browser, fixture));

  it(`打开 ${L.PAGES} 页、${L.COMMENTS} 条批注的文档，页数、页脚页码、批注栏都对`, async () => {
    const started = Date.now();
    await openDocx(browser, fixture);
    await waitForPageCount(browser, L.PAGES, LAYOUT_TIMEOUT_MS);
    console.log(`[docx-large] 打开到分完 ${L.PAGES} 页：${Date.now() - started} ms`);

    assertEqual(await paragraphText(browser, FIRST_PARAGRAPH_ID), L.FIRST_PARAGRAPH_TEXT, "第一段");
    // 每页一个页脚：前缀 + 本页页码（PAGE 域按排出来的页算）。
    const footers = await textsOf(browser, SELECTOR.docxPageChrome);
    assertEqual(footers.length, L.PAGES, "页脚个数");
    assertEqual(footers[0].trim(), `${L.FOOTER_PREFIX}1`, "第一页页脚");
    assertEqual(footers[L.PAGES - 1].trim(), `${L.FOOTER_PREFIX}${L.PAGES}`, "最后一页页脚");

    // 批注栏：回复并在所属的串里，所以是串数不是条数；已解决的串带标记。
    await waitForThreadCount(L.THREADS, `批注栏里的批注串没有排到 ${L.THREADS} 串`);
    assertEqual(
      await countOf(browser, `${SELECTOR.docxCommentThread}[data-docx-comment-resolved]`),
      L.RESOLVED_THREADS,
      "已解决的批注串个数",
    );
    assertEqual(
      await countOf(browser, SELECTOR.docxInsertion),
      L.REVISIONS / 2,
      "界面上的插入修订个数",
    );
  });

  it("修订模式改字保存后，批注一条不少", async () => {
    const insertionsBefore = countTag(await readDocumentXml(fixture), "w:ins");
    assertEqual(await countComments(fixture), L.COMMENTS, "保存前文件里的批注条数");

    await setRevisionMode(browser, true);
    await appendToParagraph(browser, FIRST_PARAGRAPH_ID, DOCX_E2E.APPENDED_TEXT);
    const started = Date.now();
    const saved = await saveDocxWithShortcut(
      browser,
      fixture,
      (xml) => countTag(xml, "w:ins") === insertionsBefore + 1,
      "文件里没有多出 1 处 w:ins",
    );
    console.log(`[docx-large] Ctrl+S 到保存收尾：${Date.now() - started} ms`);

    assert(
      insertedTexts(saved).some((text) => text.includes(DOCX_E2E.APPENDED_WORD)),
      "新加的字应在 w:ins 里",
    );
    assertEqual(countTag(saved, "w:del"), L.REVISIONS / 2, "保存后文件里的 w:del 个数");
    assertEqual(countTag(saved, "w:commentReference"), L.COMMENTS, "保存后正文里的批注引用个数");
    assertEqual(await countComments(fixture), L.COMMENTS, "保存后文件里的批注条数");

    // 保存后按磁盘重新解析并重新分页：页数、批注串不变。
    await waitForParagraphText(
      browser,
      FIRST_PARAGRAPH_ID,
      (text) => text === `${L.FIRST_PARAGRAPH_TEXT}${DOCX_E2E.APPENDED_TEXT}`,
      "保存后第一段文字不对",
    );
    await waitForPageCount(browser, L.PAGES, LAYOUT_TIMEOUT_MS);
    await waitForThreadCount(L.THREADS, `保存后批注栏里的批注串不是 ${L.THREADS} 串`);
  });
});
