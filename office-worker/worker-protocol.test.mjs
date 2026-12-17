// 经真实 worker.mjs 进程的行协议：定位失败带登记码，不带 code 的异常保持旧形状。
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildDocx, buildPptx, slideXml, textShape } from "./test-fixtures.mjs";

const WORKER = fileURLToPath(new URL("./worker.mjs", import.meta.url));
const child = spawn(process.execPath, [WORKER], { stdio: ["pipe", "pipe", "inherit"] });
const pending = new Map();
let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let at = buffer.indexOf("\n");
  while (at >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
    at = buffer.indexOf("\n");
  }
});
let nextId = 0;

function call(method, params) {
  nextId += 1;
  const id = nextId;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
}

afterAll(() => child.kill());

describe("worker.mjs failure protocol", () => {
  it("pptx shape miss → {ok:false, code:OFFICE_TARGET_NOT_FOUND}", async () => {
    const pptx_base64 = await buildPptx([slideXml(textShape("2", "<a:p><a:r><a:t>x</a:t></a:r></a:p>"))]);
    const ops = [{ kind: "pptx_replace_text", slide_index: 0, shape_id: "9", text: "y" }];
    const res = await call("pptx.applyChangeSet", { pptx_base64, change_set: { doc_kind: "pptx", ops } });
    expect(res).toMatchObject({ ok: false, code: "OFFICE_TARGET_NOT_FOUND" });
    expect(res.error).toContain("shape_id 9");
  });

  it("docx paragraph miss → {ok:false, code:OFFICE_TARGET_NOT_FOUND}", async () => {
    const docx_base64 = await buildDocx("<w:p><w:r><w:t>x</w:t></w:r></w:p>");
    const ops = [{ kind: "docx_replace_paragraph_text", paragraph_id: "p3", text: "y" }];
    const res = await call("docx.applyChangeSet", { docx_base64, change_set: { doc_kind: "docx", ops } });
    expect(res).toMatchObject({ ok: false, code: "OFFICE_TARGET_NOT_FOUND" });
  });

  it("plain errors keep the legacy shape without code", async () => {
    const res = await call("pptx.nope", {});
    expect(res).toEqual({ id: res.id, ok: false, error: "Unknown method: pptx.nope" });
  });

  it("hit path still returns ok", async () => {
    const pptx_base64 = await buildPptx([slideXml(textShape("2", "<a:p><a:r><a:t>x</a:t></a:r></a:p>"))]);
    const ops = [{ kind: "pptx_replace_text", slide_index: 0, shape_id: "2", text: "y" }];
    const res = await call("pptx.applyChangeSet", { pptx_base64, change_set: { doc_kind: "pptx", ops } });
    expect(res.ok).toBe(true);
    expect(typeof res.result.pptx_base64).toBe("string");
  });
});
