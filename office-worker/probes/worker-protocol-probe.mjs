import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const WORKER_ENTRY = new URL("../worker.mjs", import.meta.url);
const WORKER_ROOT = new URL("..", import.meta.url);

function startWorker() {
  const child = spawn(process.execPath, [fileURLToPath(WORKER_ENTRY)], {
    cwd: fileURLToPath(WORKER_ROOT),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  let seq = 1;
  const pending = new Map();
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error));
  });
  return {
    request(method, params) {
      const id = seq++;
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    close() {
      child.kill();
    },
  };
}

const worker = startWorker();
try {
  const created = await worker.request("pptx.createBlank", { title: "ORIGINAL" });
  const inspected = await worker.request("pptx.inspect", { pptx_base64: created.pptx_base64 });
  const firstText = inspected.slides[0]?.texts[0] ?? "";
  if (firstText !== "ORIGINAL") throw new Error(`inspect mismatch: ${firstText}`);

  const updated = await worker.request("pptx.applyChangeSet", {
    pptx_base64: created.pptx_base64,
    change_set: {
      doc_kind: "pptx",
      ops: [
        {
          kind: "pptx_replace_paragraph_text",
          slide_index: 0,
          shape_id: "2",
          paragraph_id: "2-p0",
          text: "UPDATED",
        },
      ],
    },
  });
  const after = await worker.request("pptx.inspect", { pptx_base64: updated.pptx_base64 });
  const afterText = after.slides[0]?.texts[0] ?? "";
  if (afterText !== "UPDATED") throw new Error(`apply mismatch: ${afterText}`);
  console.log("[PASS] office-worker protocol create/inspect/apply");
} finally {
  worker.close();
}
