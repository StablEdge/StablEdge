import readline from "node:readline";
import { stdin, stdout } from "node:process";
import { applyPptxChangeSet, createBlankPptx, inspectPptx } from "./pptx.mjs";
import { applyDocxChangeSet, createBlankDocx, inspectDocx, unprotectedDocxCopy } from "./docx.mjs";
import { applyXlsxChangeSet, inspectXlsx } from "./xlsx.mjs";
import { xlsxWriteCapabilities } from "./xlsx-write.mjs";
import { failurePayload } from "./worker-errors.mjs";
import { XLSX_SESSION_METHODS } from "./xlsx-session.mjs";
import "./xlsx-session-query-kinds.mjs";
// 批 2：草稿挂点、按路径保存的依赖注入（Agent 的 xlsx_* op 保存走临时会话重算公式缓存值）和 edit 方法。
import { handleXlsxSessionEdit } from "./xlsx-draft-register.mjs";
import { METHOD_XLSX_READ_RANGE, readXlsxRange } from "./xlsx-read-range.mjs";
import { METHOD_XLSX_READ_SUMMARY, readXlsxSummary } from "./xlsx-read-summary.mjs";

const METHOD_APPLY_CHANGE_SET = "pptx.applyChangeSet";
const METHOD_CREATE_BLANK = "pptx.createBlank";
const METHOD_INSPECT = "pptx.inspect";
const METHOD_DOCX_APPLY_CHANGE_SET = "docx.applyChangeSet";
const METHOD_DOCX_CREATE_BLANK = "docx.createBlank";
const METHOD_DOCX_INSPECT = "docx.inspect";
const METHOD_DOCX_UNPROTECTED_COPY = "docx.unprotectedCopy";
const METHOD_XLSX_APPLY_CHANGE_SET = "xlsx.applyChangeSet";
const METHOD_XLSX_INSPECT = "xlsx.inspect";
const METHOD_XLSX_CAPABILITIES = "xlsx.capabilities";
const METHOD_XLSX_SESSION_EDIT = "xlsx.session.edit";

function ok(id, result) {
  stdout.write(`${JSON.stringify({ id, ok: true, result })}\n`);
}

function fail(id, error) {
  stdout.write(`${JSON.stringify(failurePayload(id, error))}\n`);
}

async function handle(msg) {
  if (msg.method === METHOD_APPLY_CHANGE_SET) return applyPptxChangeSet(msg.params);
  if (msg.method === METHOD_CREATE_BLANK) return createBlankPptx(msg.params);
  if (msg.method === METHOD_INSPECT) return inspectPptx(msg.params);
  if (msg.method === METHOD_DOCX_APPLY_CHANGE_SET) return applyDocxChangeSet(msg.params);
  if (msg.method === METHOD_DOCX_CREATE_BLANK) return createBlankDocx(msg.params);
  if (msg.method === METHOD_DOCX_INSPECT) return inspectDocx(msg.params);
  if (msg.method === METHOD_DOCX_UNPROTECTED_COPY) return unprotectedDocxCopy(msg.params);
  if (msg.method === METHOD_XLSX_APPLY_CHANGE_SET) return applyXlsxChangeSet(msg.params);
  if (msg.method === METHOD_XLSX_INSPECT) return inspectXlsx(msg.params);
  // Excel Canvas 会话：open / layout / readBlocks / query / close（批 1）；edit（批 2，草稿覆盖层）。
  if (Object.hasOwn(XLSX_SESSION_METHODS, msg.method)) return XLSX_SESSION_METHODS[msg.method](msg.params);
  if (msg.method === METHOD_XLSX_SESSION_EDIT) return handleXlsxSessionEdit(msg.params);
  if (msg.method === METHOD_XLSX_CAPABILITIES) return xlsxWriteCapabilities();
  // Agent office read_range（批 4）：按路径开临时会话读一个区间。
  if (msg.method === METHOD_XLSX_READ_RANGE) return readXlsxRange(msg.params);
  // Agent office read_content 读 xlsx（批 4）：临时会话只取结构 + 每表前若干格，不整本解析。
  if (msg.method === METHOD_XLSX_READ_SUMMARY) return readXlsxSummary(msg.params);
  throw new Error(`Unknown method: ${msg.method}`);
}

const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (error) {
    fail(null, error);
    return;
  }
  handle(msg).then((result) => ok(msg.id, result)).catch((error) => fail(msg.id, error));
});
