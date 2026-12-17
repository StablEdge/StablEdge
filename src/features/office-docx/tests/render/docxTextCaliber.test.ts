// @vitest-environment node
/**
 * 文本口径：worker 解析出的段落文字、run 拼接、写入用的 run 单元、textOf 四者一致；
 * 前端修订模式本地模拟（applyTrackedParagraphEdit）与 worker 修订写入后重新解析的结果一致。
 *
 * worker 模块按相对路径动态导入（不进 tsc 的类型检查）。完整写入往返（applyDocxChangeSet）
 * 依赖 @xmldom/xmldom，环境里没有该依赖时跳过，改由「worker 写入测试里的期望 XML」对拍。
 */
import { describe, expect, it } from "vitest";

import type { DocxRun } from "../../../../generated/commands";
import type { DocxModel } from "../../model/docxModel";
import { applyTrackedParagraphEdit } from "../../model/docxTrackedEdit";
import type { DocxParagraphModel } from "../../ui/review/docxReviewModel";

type AnyFn = (...args: never[]) => unknown;
type WorkerModule = Record<string, AnyFn>;

async function worker(file: string): Promise<WorkerModule> {
  const href = new URL(`../../../../../office-worker/${file}`, import.meta.url).href;
  return (await import(/* @vite-ignore */ href)) as WorkerModule;
}

async function optionalWorker(file: string): Promise<WorkerModule | null> {
  try {
    return await worker(file);
  } catch {
    return null;
  }
}

const xmlMod = await worker("docx-xml.mjs");
const runTextMod = await worker("docx-run-text.mjs");
const paragraphMod = await worker("docx-paragraph.mjs");
const stylesMod = await worker("docx-styles.mjs");
const themeMod = await worker("docx-theme.mjs");
const numberingMod = await worker("docx-numbering.mjs");
const reviewMod = await worker("docx-review.mjs");
/** 写入往返夹具：缺 @xmldom/xmldom 等依赖时为 null。 */
const writeHelper = await optionalWorker("docx-review-write.test-helper.mjs");

const textOf = xmlMod.textOf as (xml: string) => string;
const paragraphUnits = runTextMod.paragraphUnits as (xml: string) => { text: string }[];
const parseParagraph = paragraphMod.parseParagraph as unknown as (
  pXml: string,
  blockIndex: number,
  styles: unknown,
  theme: unknown,
  numbering: unknown,
  counters: Map<string, number>,
  opts: { absStart?: number; review?: unknown },
) => DocxParagraphModel;
const parseStyles = stylesMod.parseStyles as unknown as (xml: string, theme: unknown) => unknown;
const parseTheme = themeMod.parseTheme as unknown as (xml: string) => unknown;
const parseNumbering = numberingMod.parseNumbering as unknown as (xml: string) => unknown;
const createReviewContext = reviewMod.createReviewContext as unknown as (docXml: string) => unknown;

const ME = "我";
const DATE = "2026-02-01T10:00:00Z";
const BOLD = "<w:rPr><w:b/></w:rPr>";
const RED = '<w:rPr><w:color w:val="FF0000"/></w:rPr>';
const rev = (id: number, author = "Alice") => `w:id="${id}" w:author="${author}" w:date="${DATE}"`;
const t = (text: string, rPr = "") => `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const delRun = (text: string, rPr = "") =>
  `<w:r>${rPr}<w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const tab = (rPr = "") => `<w:r>${rPr}<w:tab/></w:r>`;
const p = (inner: string) => `<w:p>${inner}</w:p>`;

const theme = parseTheme("");
const styles = parseStyles("", theme);

/** 按 worker inspect 的方式解析单个段落（document.xml 里只有这一段）。 */
function parse(pXml: string): DocxParagraphModel {
  const docXml = `<w:document><w:body>${pXml}</w:body></w:document>`;
  return parseParagraph(pXml, 0, styles, theme, parseNumbering(""), new Map(), {
    absStart: docXml.indexOf(pXml),
    review: createReviewContext(docXml),
  });
}

function modelOf(paragraph: DocxParagraphModel): DocxModel {
  return { blocks: [paragraph] } as unknown as DocxModel;
}

function trackedEdit(beforeXml: string, text: string, author = ME): DocxParagraphModel {
  const base = modelOf(parse(beforeXml));
  const next = applyTrackedParagraphEdit(base, base, "p0", text, author);
  return next.blocks[0] as DocxParagraphModel;
}

/** 与 id / 日期 / run 切分无关的修订形状：相邻同类合并成一段。 */
function segments(runs: readonly DocxRun[]): string[] {
  const out: { key: string; text: string }[] = [];
  for (const run of runs) {
    const text = run.text || run.deletedText || "";
    if (!text) continue;
    const key = [
      run.revision?.kind ?? "-",
      run.revision?.author ?? "",
      run.parentRevision?.kind ?? "",
      run.parentRevision?.author ?? "",
    ].join("|");
    const last = out[out.length - 1];
    if (last && last.key === key) last.text += text;
    else out.push({ key, text });
  }
  return out.map((s) => `${s.key}:${s.text}`);
}

const joinRuns = (runs: readonly DocxRun[]) => runs.map((run) => run.text).join("");

describe("worker text caliber", () => {
  const mixed = p(
    `${t("A&amp;B ", BOLD)}<w:ins ${rev(1)}>${t("new ")}</w:ins>` +
      `<w:del ${rev(2, "Bob")}>${delRun("old ")}</w:del>${tab()}${t("tail &lt;x&gt;", RED)}`,
  );

  it("block.text, run texts, write units and textOf agree (final view)", () => {
    const block = parse(mixed);
    const expected = "A&B new \ttail <x>";
    expect(block.text).toBe(expected);
    expect(joinRuns(block.runs)).toBe(expected);
    expect(
      paragraphUnits(mixed)
        .map((unit) => unit.text)
        .join(""),
    ).toBe(expected);
    expect(textOf(mixed)).toBe(expected);
  });

  it("deleted text lives only in deletedText of the removed run", () => {
    const block = parse(mixed);
    const removed = block.runs.filter((run) => run.revision?.kind === "del");
    expect(removed.map((run) => [run.text, run.deletedText])).toEqual([["", "old "]]);
  });

  it("local tracked edit keeps run texts joined equal to the new paragraph text", () => {
    const edited = trackedEdit(mixed, "A&B newer \ttail");
    expect(edited.text).toBe("A&B newer \ttail");
    expect(joinRuns(edited.runs)).toBe("A&B newer \ttail");
  });
});

/**
 * worker 写入后的期望 XML 摘自 office-worker/docx-tracked-edit.test.mjs 的断言
 * （作者换成 ME），用来对拍前端本地模拟出的修订形状。
 */
const MIRROR_CASES: { name: string; before: string; text: string; workerAfter: string }[] = [
  {
    name: "replacement: w:del then w:ins at the same place",
    before: p(t("a cat sat", RED)),
    text: "a dog sat",
    workerAfter: p(
      `${t("a ", RED)}<w:del ${rev(1, ME)}>${delRun("cat", RED)}</w:del>` +
        `<w:ins ${rev(0, ME)}>${t("dog", RED)}</w:ins>${t(" sat", RED)}`,
    ),
  },
  {
    name: "pure insertion",
    before: p(t("Hello world", BOLD)),
    text: "Hello brave world",
    workerAfter: p(
      `${t("Hello ", BOLD)}<w:ins ${rev(0, ME)}>${t("brave ", BOLD)}</w:ins>${t("world", BOLD)}`,
    ),
  },
  {
    name: "deletion across differently formatted runs",
    before: p(`${t("Keep ")}${t("bold", BOLD)}${t("red", RED)}${t(" end")}`),
    text: "Keep end",
    workerAfter: p(
      `${t("Keep ")}<w:del ${rev(0, ME)}>${delRun("bold", BOLD)}${delRun("red", RED)}` +
        `${delRun(" ")}</w:del>${t("end")}`,
    ),
  },
  {
    name: "deleting inside the author's own insertion removes the text outright",
    before: p(`${t("A ")}<w:ins ${rev(3, ME)}>${t("abc")}</w:ins>${t(" Z")}`),
    text: "A ac Z",
    workerAfter: p(`${t("A ")}<w:ins ${rev(3, ME)}>${t("a")}${t("c")}</w:ins>${t(" Z")}`),
  },
  {
    name: "typing inside someone else's insertion splits it",
    before: p(`<w:ins ${rev(5, "Bob")}>${t("abcd")}</w:ins>`),
    text: "abXcd",
    workerAfter: p(
      `<w:ins ${rev(5, "Bob")}>${t("ab")}</w:ins><w:ins ${rev(6, ME)}>${t("X")}</w:ins>` +
        `<w:ins ${rev(7, "Bob")}>${t("cd")}</w:ins>`,
    ),
  },
];

describe("local tracked edit mirrors the worker's tracked write", () => {
  it.each(MIRROR_CASES)("$name", ({ before, text, workerAfter }) => {
    const local = trackedEdit(before, text);
    const written = parse(workerAfter);
    expect(written.text).toBe(text);
    expect(local.text).toBe(written.text);
    expect(segments(local.runs)).toEqual(segments(written.runs));
  });

  const roundTripCases = [
    ...MIRROR_CASES.map(({ name, before, text }) => ({ name, before, text })),
    {
      name: "deleting inside someone else's insertion nests w:del in w:ins",
      before: p(`${t("x ")}<w:ins ${rev(5, "Bob")}>${t("abcd")}</w:ins>`),
      text: "x ad",
    },
  ];

  it.skipIf(!writeHelper).each(roundTripCases)(
    "round trip through applyDocxChangeSet: $name",
    async ({ before, text }) => {
      const applyTo = writeHelper!.applyTo as unknown as (
        body: string,
        ops: unknown[],
      ) => Promise<{ inspect: () => Promise<{ blocks: DocxParagraphModel[] }> }>;
      const op = {
        kind: "docx_replace_paragraph_text",
        paragraph_id: "p0",
        text,
        tracked: { author: ME, date: DATE },
      };
      const model = await (await applyTo(before, [op])).inspect();
      const written = model.blocks[0];
      const local = trackedEdit(before, text);
      expect(written.text).toBe(text);
      expect(segments(local.runs)).toEqual(segments(written.runs));
    },
  );
});
