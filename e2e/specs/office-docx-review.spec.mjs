/**
 * DOCX 修订端到端（0.4.5 docx 第 6 期）：三种修订视图 → 接受 / 拒绝 → 修订模式改字并保存 →
 * 撤销越过保存点 → 重做 → 全部接受 → 关闭重开。大文档在 `office-docx-large.spec.mjs`。
 *
 * 落盘内容在 Node 侧解包 word/document.xml、word/comments.xml 校验，撤销 / 重做比整个文件的 SHA-256
 * （撤销把保存前的字节原样写回，不是「内容等价」）。界面上的文字只作辅证。
 *
 * 夹具：`helpers/docx-fixture.mjs` 在 Node 侧生成 docx，写到当前项目根目录，测试结束删除。
 * 打开：把路径发到对话里（fake LLM 通道，不访问模型），右键 →「内置编辑器」。
 * 各条用例共用同一份文件，按书写顺序依次执行，前一条失败时后面的结果没有意义。
 *
 * 运行：`npm run test:e2e:docx`（需要 P10_E2E_USERNAME / P10_E2E_PASSWORD，见 e2e/README.md）。
 */
import { REVIEW_FIXTURE, reviewFixtureSpec } from "../helpers/docx-fixture.mjs";
import { ensureLoggedInAndAtMainShell } from "../helpers/login.mjs";
import {
  acceptAllRevisions,
  actOnRevision,
  appendToParagraph,
  assert,
  assertEqual,
  clickEditorButton,
  countComments,
  countOf,
  countTag,
  fileSha256,
  insertedTexts,
  openDocx,
  paragraphText,
  readDocumentXml,
  removeDocxFixture,
  saveDocxWithShortcut,
  setReviewView,
  setRevisionMode,
  textsOf,
  waitForClean,
  waitForDocumentXml,
  waitForFileHash,
  waitForParagraphText,
  writeDocxFixture,
} from "../helpers/office-docx.mjs";
import {
  OFFICE_E2E_CMD,
  closeEditorTab,
  postPathMessage,
  tauriInvoke,
} from "../helpers/office.mjs";
import { DOCX_E2E, SELECTOR } from "../helpers/selectors.mjs";

const F = REVIEW_FIXTURE;
/** 带标记 / 最终版：插入的字在，被删的字不在行内（带标记视图下它在批注栏的气泡里）。 */
const REVISED_FINAL_TEXT = `Kept ${F.INSERTED_TEXT} middle  tail`;
/** 原始版：插入的字不在，被删的字在。 */
const REVISED_ORIGINAL_TEXT = `Kept  middle ${F.DELETED_TEXT} tail`;
/** 插入被拒绝、删除被接受之后。 */
const REVISED_RESOLVED_TEXT = "Kept  middle  tail";
const EDITED_TARGET_TEXT = `${F.TARGET_TEXT}${DOCX_E2E.APPENDED_TEXT}`;

describe("Office docx review E2E", () => {
  let fixture = null;
  let hashBeforeSave = null;
  let hashAfterSave = null;

  before(async () => {
    await ensureLoggedInAndAtMainShell(browser);
    fixture = await writeDocxFixture(browser, reviewFixtureSpec(), "review");
    await postPathMessage(browser, fixture);
    await openDocx(browser, fixture);
  });

  after(() => removeDocxFixture(browser, fixture));

  it("三种修订视图各显示各的文字", async () => {
    // 默认是带标记：插入的字在行内，被删的字在批注栏的气泡里，批注在批注栏。
    assertEqual(await paragraphText(browser, F.PLAIN_ID), F.PLAIN_TEXT, "纯文字段");
    assertEqual(
      await paragraphText(browser, F.REVISED_ID),
      REVISED_FINAL_TEXT,
      "带标记视图的修订段",
    );
    assertEqual(
      (await textsOf(browser, SELECTOR.docxInsertion)).join("|"),
      F.INSERTED_TEXT,
      "带标记视图里的插入文字",
    );
    const balloons = await textsOf(browser, SELECTOR.docxRevisionBalloon);
    assert(
      balloons.some((text) => text.includes(F.DELETED_TEXT)),
      `带标记视图的批注栏里没有被删文字的气泡：${JSON.stringify(balloons)}`,
    );
    const threads = await textsOf(browser, SELECTOR.docxCommentThread);
    assert(
      threads.length === 1 && threads[0].includes(F.COMMENT_TEXT),
      `带标记视图的批注栏里应有 1 串批注：${JSON.stringify(threads)}`,
    );

    await setReviewView(browser, DOCX_E2E.VIEW_FINAL);
    await waitForParagraphText(
      browser,
      F.REVISED_ID,
      (text) => text === REVISED_FINAL_TEXT,
      "最终版的修订段文字不对",
    );
    assertEqual(await countOf(browser, SELECTOR.docxInsertion), 0, "最终版里的修订标记个数");
    assertEqual(await countOf(browser, SELECTOR.docxRevisionBalloon), 0, "最终版里的修订气泡个数");

    await setReviewView(browser, DOCX_E2E.VIEW_ORIGINAL);
    await waitForParagraphText(
      browser,
      F.REVISED_ID,
      (text) => text === REVISED_ORIGINAL_TEXT,
      "原始版的修订段文字不对",
    );

    await setReviewView(browser, DOCX_E2E.VIEW_MARKUP);
    await waitForParagraphText(
      browser,
      F.REVISED_ID,
      (text) => text === REVISED_FINAL_TEXT,
      "切回带标记视图后修订段文字不对",
    );
  });

  it("拒绝插入、接受删除，立即写进文件", async () => {
    // 点正文里的插入文字，在弹出框里拒绝。
    await actOnRevision(browser, SELECTOR.docxInsertion, DOCX_E2E.REJECT);
    const rejected = await waitForDocumentXml(
      browser,
      fixture,
      (xml) => countTag(xml, "w:ins") === 0,
      "拒绝插入后文件里还有 w:ins",
    );
    assert(!rejected.includes(F.INSERTED_TEXT), "拒绝插入后文件里还留着插入的字");
    assertEqual(countTag(rejected, "w:del"), 1, "拒绝插入后文件里的 w:del 个数");
    await waitForParagraphText(
      browser,
      F.REVISED_ID,
      (text) => text === REVISED_RESOLVED_TEXT,
      "拒绝插入后修订段文字不对",
    );

    // 用工具栏的导航条走到剩下的那处删除，接受。
    await clickEditorButton(browser, DOCX_E2E.NEXT_REVISION);
    await clickEditorButton(browser, DOCX_E2E.ACCEPT);
    const accepted = await waitForDocumentXml(
      browser,
      fixture,
      (xml) => countTag(xml, "w:del") === 0,
      "接受删除后文件里还有 w:del",
    );
    assert(!accepted.includes(F.DELETED_TEXT), "接受删除后文件里还留着被删的字");
    assert(accepted.includes(F.TARGET_TEXT), "接受删除后别的段落丢了");
    assertEqual(await countComments(fixture), 1, "接受 / 拒绝后文件里的批注条数");
    await waitForClean(browser, "接受删除");
    assertEqual(
      await paragraphText(browser, F.REVISED_ID),
      REVISED_RESOLVED_TEXT,
      "接受删除后修订段",
    );

    const versions = await tauriInvoke(browser, OFFICE_E2E_CMD.OFFICE_VERSION_LIST_ALL, {
      path: fixture,
    });
    assert(
      Array.isArray(versions) && versions.length > 0,
      `接受 / 拒绝写入后版本列表是空的：${JSON.stringify(versions)}`,
    );
  });

  it("修订模式下改字，保存后文件里是修订标记", async () => {
    hashBeforeSave = fileSha256(fixture);
    await setRevisionMode(browser, true);
    await appendToParagraph(browser, F.TARGET_ID, DOCX_E2E.APPENDED_TEXT);
    const saved = await saveDocxWithShortcut(
      browser,
      fixture,
      (xml) => countTag(xml, "w:ins") === 1,
      "文件里没有出现 w:ins",
    );
    hashAfterSave = fileSha256(fixture);

    const inserted = insertedTexts(saved);
    assert(
      inserted.length === 1 && inserted[0].includes(DOCX_E2E.APPENDED_WORD),
      `新加的字应在 w:ins 里：${JSON.stringify(inserted)}`,
    );
    assert(!inserted[0].includes(F.TARGET_TEXT), "原有的字不应被包进 w:ins");
    assert(saved.includes(F.TARGET_TEXT), "保存后原有的字丢了");
    assertEqual(countTag(saved, "w:del"), 0, "只补字的修订不应产生 w:del");
    assertEqual(await countComments(fixture), 1, "修订模式保存后文件里的批注条数");
    assert(hashAfterSave !== hashBeforeSave, "保存前后文件哈希相同");

    // 保存后按磁盘重新解析：界面上还是这段字，修订拿到文件里的真实标识。
    await waitForParagraphText(
      browser,
      F.TARGET_ID,
      (text) => text === EDITED_TARGET_TEXT,
      "保存后目标段文字不对",
    );
    const ids = await browser.execute(
      (css) =>
        Array.from(document.querySelectorAll(css)).map(
          (el) => el.getAttribute("data-docx-revision-id") ?? "",
        ),
      SELECTOR.docxInsertion,
    );
    assert(
      ids.length === 1 && !ids[0].startsWith(DOCX_E2E.LOCAL_REVISION_PREFIX),
      `保存后修订应换成文件里的标识：${JSON.stringify(ids)}`,
    );
  });

  it("撤销越过保存点：文件回到保存前的字节，文字复原", async () => {
    assert(hashBeforeSave && hashAfterSave, "上一条用例没有完成保存，无法验证撤销");
    await clickEditorButton(browser, DOCX_E2E.UNDO);
    await waitForFileHash(
      browser,
      fixture,
      hashBeforeSave,
      "撤销后文件没有回到保存前的字节（应逐字节写回）",
    );
    await waitForParagraphText(
      browser,
      F.TARGET_ID,
      (text) => text === F.TARGET_TEXT,
      "撤销后目标段文字没有复原",
    );
    // 一次撤销同时退掉「保存」和「改字」：既没有落盘的修订，也没有留下未保存的修改。
    await waitForClean(browser, "撤销");
    assertEqual(countTag(await readDocumentXml(fixture), "w:ins"), 0, "撤销后文件里的 w:ins 个数");
    assertEqual(await countOf(browser, SELECTOR.docxInsertion), 0, "撤销后界面上的修订标记个数");
    assertEqual(await countComments(fixture), 1, "撤销后文件里的批注条数");
  });

  it("重做：文件回到保存后的字节", async () => {
    assert(hashBeforeSave && hashAfterSave, "前面的用例没有完成保存，无法验证重做");
    await clickEditorButton(browser, DOCX_E2E.REDO);
    await waitForFileHash(
      browser,
      fixture,
      hashAfterSave,
      "重做后文件没有回到保存后的字节（应逐字节写回）",
    );
    await waitForParagraphText(
      browser,
      F.TARGET_ID,
      (text) => text === EDITED_TARGET_TEXT,
      "重做后目标段文字不对",
    );
    await waitForClean(browser, "重做");
    assertEqual(await countOf(browser, SELECTOR.docxInsertion), 1, "重做后界面上的修订标记个数");
  });

  it("全部接受后关闭重开，文件和界面都没有修订", async () => {
    await acceptAllRevisions(browser);
    const accepted = await waitForDocumentXml(
      browser,
      fixture,
      (xml) => countTag(xml, "w:ins") === 0 && countTag(xml, "w:del") === 0,
      "全部接受后文件里还有修订标记",
    );
    assert(accepted.includes(DOCX_E2E.APPENDED_WORD), "全部接受后新加的字丢了");
    assertEqual(await countComments(fixture), 1, "全部接受后文件里的批注条数");
    await waitForClean(browser, "全部接受");

    await closeEditorTab(browser, fixture);
    await openDocx(browser, fixture);
    assertEqual(await paragraphText(browser, F.TARGET_ID), EDITED_TARGET_TEXT, "重开后目标段");
    assertEqual(await paragraphText(browser, F.REVISED_ID), REVISED_RESOLVED_TEXT, "重开后修订段");
    assertEqual(await countOf(browser, SELECTOR.docxInsertion), 0, "重开后界面上的修订标记个数");
    const threads = await textsOf(browser, SELECTOR.docxCommentThread);
    assert(
      threads.length === 1 && threads[0].includes(F.COMMENT_TEXT),
      `重开后批注应还在：${JSON.stringify(threads)}`,
    );
  });
});
