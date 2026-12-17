/**
 * Office 端到端冒烟（0.4.5 任务四十五 范围 6）：打开 pptx → 改标题 → Ctrl+S 保存 → 关闭重开校验。
 *
 * 覆盖 45-1 的人工保存链路：编辑器本地改动 → `office_save_pptx` 写回原文件 → 读回刷新标签 →
 * `office-manual` 作用域记版本。落盘内容在 Node 侧解包 slide1.xml 校验，不只看 UI。
 *
 * 夹具：经宿主 `office_create_pptx` 在当前项目根目录建一份带标题的 pptx，测试结束删除。
 * 打开：把路径发到对话里（fake LLM 通道，不访问模型），右键 →「内置编辑器」。
 *
 * 运行：`npm run test:e2e:office`（需要 P10_E2E_USERNAME / P10_E2E_PASSWORD，见 e2e/README.md）。
 */
import fs from "node:fs";
import {
  OFFICE_E2E_CMD,
  closeEditorTab,
  createPptxFixture,
  officeEditorText,
  openInBuiltinEditor,
  postPathMessage,
  readFirstSlideXml,
  replaceParagraphText,
  saveWithShortcut,
  tauriInvoke,
} from "../helpers/office.mjs";
import { ensureLoggedInAndAtMainShell } from "../helpers/login.mjs";
import { OFFICE_E2E } from "../helpers/selectors.mjs";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

describe("Office pptx save E2E", () => {
  let fixture = null;

  before(async () => {
    await ensureLoggedInAndAtMainShell(browser);
    fixture = await createPptxFixture(browser, OFFICE_E2E.ORIGINAL_TITLE);
  });

  after(() => {
    if (fixture) fs.rmSync(fixture, { force: true });
  });

  it("打开 pptx，改标题后 Ctrl+S 保存，关闭重开仍是新内容", async () => {
    const originalXml = await readFirstSlideXml(fixture);
    assert(originalXml.includes(OFFICE_E2E.ORIGINAL_TITLE), "夹具 pptx 里没有原始标题");

    await postPathMessage(browser, fixture);
    await openInBuiltinEditor(browser, fixture);
    assert(
      (await officeEditorText(browser)).includes(OFFICE_E2E.ORIGINAL_TITLE),
      "编辑器没有显示夹具的原始标题",
    );

    await replaceParagraphText(browser, OFFICE_E2E.ORIGINAL_TITLE, OFFICE_E2E.EDITED_TITLE);
    await saveWithShortcut(browser, fixture, OFFICE_E2E.EDITED_TITLE);

    const savedXml = await readFirstSlideXml(fixture);
    assert(savedXml.includes(OFFICE_E2E.EDITED_TITLE), "保存后 slide1.xml 里没有新标题");
    assert(!savedXml.includes(OFFICE_E2E.ORIGINAL_TITLE), "保存后 slide1.xml 里还留着原标题");

    const versions = await tauriInvoke(browser, OFFICE_E2E_CMD.OFFICE_VERSION_LIST_ALL, {
      path: fixture,
    });
    assert(
      Array.isArray(versions) && versions.some((v) => v.threadId === OFFICE_E2E.MANUAL_THREAD_ID),
      `人工保存后版本列表里没有 ${OFFICE_E2E.MANUAL_THREAD_ID} 版本：${JSON.stringify(versions)}`,
    );

    await closeEditorTab(browser, fixture);
    await openInBuiltinEditor(browser, fixture);
    const reopened = await officeEditorText(browser);
    assert(reopened.includes(OFFICE_E2E.EDITED_TITLE), "重开后编辑器没有显示保存的新标题");
    assert(!reopened.includes(OFFICE_E2E.ORIGINAL_TITLE), "重开后编辑器仍显示原标题");
  });
});
