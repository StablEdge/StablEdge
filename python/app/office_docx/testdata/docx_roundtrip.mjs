// pytest（test_docx_worker_roundtrip.py）用：拼一份带修订与批注的 docx，经 office-worker 的 inspect / apply 往返。
// 只读依赖 office-worker（docx.mjs 与只依赖 jszip 的 test-fixtures.mjs），不随运行期加载。
// 用法：node docx_roundtrip.mjs <office-worker 目录> build|apply，stdin 传 JSON，stdout 回 JSON。
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [workerDir, mode] = process.argv.slice(2);
const load = (name) => import(pathToFileURL(`${workerDir}/${name}`).href);
const { inspectDocx, applyDocxChangeSet } = await load("docx.mjs");
const { buildDocx } = await load("test-fixtures.mjs");
const input = JSON.parse(readFileSync(0, "utf8") || "{}");

const DATE = "2026-02-01T10:00:00Z";
const REVISION_ID_BASE = 1000;
const t = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const rev = (id, author) => `w:id="${REVISION_ID_BASE + id}" w:author="${author}" w:date="${DATE}"`;

function paragraph(index, commented) {
  const inner =
    t(`Paragraph ${index} keeps this sentence as the base text of the review fixture. `) +
    `<w:ins ${rev(index * 2, "Alice")}>${t(`inserted words ${index}`)}</w:ins>` +
    `<w:del ${rev(index * 2 + 1, "Bob")}><w:r><w:delText xml:space="preserve"> removed words ${index}</w:delText></w:r></w:del>`;
  if (!commented) return `<w:p>${inner}</w:p>`;
  return (
    `<w:p><w:commentRangeStart w:id="${index}"/>${inner}<w:commentRangeEnd w:id="${index}"/>` +
    `<w:r><w:commentReference w:id="${index}"/></w:r></w:p>`
  );
}

const comment = (index) =>
  `<w:comment w:id="${index}" w:author="Carol" w:initials="C" w:date="${DATE}">` +
  `<w:p><w:r><w:annotationRef/></w:r>${t(`Reviewer note ${index}: please double check the figures in this paragraph.`)}</w:p>` +
  "</w:comment>";

async function build({ paragraphs = 1, comments = 0 }) {
  const body = [];
  for (let i = 0; i < paragraphs; i += 1) body.push(paragraph(i, i < comments));
  body.push(`<w:p>${t("Plain closing paragraph.")}</w:p>`);
  const notes = Array.from({ length: comments }, (_, i) => comment(i)).join("");
  const parts = comments ? { "word/comments.xml": notes } : {};
  const base64 = await buildDocx(body.join(""), "", parts);
  return { base64, model: await inspectDocx({ docx_base64: base64 }) };
}

async function apply({ base64, change_set }) {
  const result = await applyDocxChangeSet({ docx_base64: base64, change_set });
  return { base64: result.docx_base64, model: await inspectDocx({ docx_base64: result.docx_base64 }) };
}

const output = mode === "apply" ? await apply(input) : await build(input);
process.stdout.write(JSON.stringify(output));
