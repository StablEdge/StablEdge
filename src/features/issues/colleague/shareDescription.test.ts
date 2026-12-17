/** B4：同事转发 / 派任务接进来的任务，描述只在显示时整理。 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  INTAKE_TASK_DONE_LABEL,
  INTAKE_TASK_DUE_LABEL,
  INTAKE_TASK_LINKS_LABEL,
  isShareDescription,
  tidyShareDescription,
  type ShareDescriptionContext,
} from "./shareDescription";

const LINK = "stabledge://share/7d1f0c7e-0000-4000-8000-000000000001";
const ACTOR = "u_5f2c9a";
const BODY = "把官网定价页三个档位的截图换成新版";
const DONE = "三张截图都换好，深浅色各一张";
const DUE = "2026-11-14T12:00:00+08:00";
const URL_A = "https://example.com/pricing";
const URL_B = "https://example.com/brand";

/** 宿主 `INTAKE_TASK_LINK_BULLET`：链接每行的开头。 */
const BULLET = "- ";

const EMPTY: ShareDescriptionContext = { title: "", acceptance: "", dueAt: null, linkValues: [] };

/** 宿主 `plain_description` 的写法：链接行、发起人行、空行、每行带引用符的正文。 */
function hostDescription(text: string, scope = ""): string {
  const scopePart = scope ? `\n\n${scope}` : "";
  return `${LINK}\n${ACTOR}${scopePart}\n\n> ${text.replace(/\n/g, "\n> ")}`;
}

const TASK_TEXT = [
  BODY,
  `${INTAKE_TASK_DONE_LABEL}${DONE}`,
  `${INTAKE_TASK_DUE_LABEL}${DUE}`,
  `${INTAKE_TASK_LINKS_LABEL}\n${BULLET}定价页：${URL_A}\n${BULLET}${URL_B}`,
].join("\n\n");

describe("tidyShareDescription", () => {
  it("不是转发深链开头的描述原样返回", () => {
    expect(isShareDescription("手写的描述")).toBe(false);
    expect(tidyShareDescription("手写的描述\n\n> 引用", EMPTY)).toBe("手写的描述\n\n> 引用");
    const github = `https://github.com/acme/app/issues/3\noctocat\n\n> 修一下`;
    expect(tidyShareDescription(github, EMPTY)).toBe(github);
  });

  it("去掉来源链接行、发起人行和引用符号", () => {
    const tidy = tidyShareDescription(hostDescription(`${BODY}\n第二行`), EMPTY);
    expect(tidy).toBe(`${BODY}\n第二行`);
    expect(tidy).not.toContain(LINK);
    expect(tidy).not.toContain(ACTOR);
  });

  it("验收标准、截止已在别处显示时不再重复；没写进去的照旧显示", () => {
    const description = hostDescription(TASK_TEXT);
    const shown = tidyShareDescription(description, {
      title: "换定价页截图",
      acceptance: DONE,
      dueAt: 1,
      linkValues: [],
    });
    expect(shown).not.toContain(INTAKE_TASK_DONE_LABEL);
    expect(shown).not.toContain(INTAKE_TASK_DUE_LABEL);
    expect(shown).toContain(BODY);
    // 链接没进「关联」时留在描述里，不能丢。
    expect(shown).toContain(URL_A);
    expect(shown).toContain(URL_B);

    const kept = tidyShareDescription(description, EMPTY);
    expect(kept).toContain(`${INTAKE_TASK_DONE_LABEL}${DONE}`);
    expect(kept).toContain(`${INTAKE_TASK_DUE_LABEL}${DUE}`);
  });

  it("「相关链接」里已在关联显示的去掉，全都显示过就整段不要", () => {
    const description = hostDescription(TASK_TEXT);
    const partial = tidyShareDescription(description, { ...EMPTY, linkValues: [URL_A] });
    expect(partial).toContain(INTAKE_TASK_LINKS_LABEL);
    expect(partial).not.toContain(URL_A);
    expect(partial).toContain(URL_B);
    const all = tidyShareDescription(description, { ...EMPTY, linkValues: [URL_A, URL_B] });
    expect(all).not.toContain(INTAKE_TASK_LINKS_LABEL);
  });

  it("正文只是标题那句话时整段不要；重复的段只留一份", () => {
    expect(tidyShareDescription(hostDescription(BODY), { ...EMPTY, title: ` ${BODY} ` })).toBe("");
    // 旧单：接受时又把没带引用符的正文补在后面。
    const doubled = `${hostDescription(BODY)}\n\n${BODY}`;
    expect(tidyShareDescription(doubled, EMPTY)).toBe(BODY);
  });

  it("完成标准自己带空行时也整段去掉", () => {
    const multi = "第一条\n\n第二条";
    const description = hostDescription(`${BODY}\n\n${INTAKE_TASK_DONE_LABEL}${multi}`);
    expect(tidyShareDescription(description, { ...EMPTY, acceptance: multi })).toBe(BODY);
  });

  it("研判范围那一段保留", () => {
    const tidy = tidyShareDescription(hostDescription(BODY, "只动官网仓库"), EMPTY);
    expect(tidy).toBe(`只动官网仓库\n\n${BODY}`);
  });
});

describe("描述里的标签与宿主一致", () => {
  const rust = readFileSync(
    resolve(process.cwd(), "src-tauri/src/collab/share/constants.rs"),
    "utf8",
  );
  const rustStr = (name: string) =>
    new RegExp(`pub const ${name}: &str = "([^"]*)";`).exec(rust)?.[1];

  it("怎样算完成 / 截止 / 相关链接 / 链接行开头", () => {
    expect(rustStr("INTAKE_TASK_LINK_BULLET")).toBe(BULLET);
    expect(rustStr("INTAKE_TASK_DONE_LABEL")).toBe(INTAKE_TASK_DONE_LABEL);
    expect(rustStr("INTAKE_TASK_DUE_LABEL")).toBe(INTAKE_TASK_DUE_LABEL);
    expect(rustStr("INTAKE_TASK_LINKS_LABEL")).toBe(INTAKE_TASK_LINKS_LABEL);
  });
});
