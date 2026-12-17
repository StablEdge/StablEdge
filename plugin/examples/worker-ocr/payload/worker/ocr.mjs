import readline from "node:readline";

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
// 每个阶段之间的停顿只为了让进度条可见（宿主每 100 ms 最多投一条）。
const STAGE_DELAY_MS = 300;

lines.on("line", async (line) => {
  try {
    const request = JSON.parse(line);
    if (request.method === "$/cancelRequest") return;
    let result;
    if (request.method === "worker.initialize") {
      result = {
        plugin_id: request.params.plugin_id,
        worker_id: request.params.worker_id,
        protocol_version: "2.0",
        methods: ["ocr.recognize"],
        features: ["cancel"],
        runtime_version: process.version,
      };
    } else if (request.method === "worker.health") {
      result = { status: "degraded", detail: "Fallback only: no OCR model is bundled" };
    } else if (request.method === "worker.invoke") {
      if (request.params.operation !== "ocr.recognize") {
        send({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32601, message: "Unknown operation" },
        });
        return;
      }
      // worker.progress：request_id 用本次 worker.invoke 的 JSON-RPC id，帧不带 id。
      const progress = (value, message) =>
        send({
          jsonrpc: "2.0",
          method: "worker.progress",
          params: { request_id: request.id, progress: value, message },
        });
      progress(0, "Preparing fallback recognizer");
      await new Promise((resolve) => setTimeout(resolve, STAGE_DELAY_MS));
      progress(0.5, "Recognizing text");
      await new Promise((resolve) => setTimeout(resolve, STAGE_DELAY_MS));
      progress(1, "Finished");
      result = {
        output: {
          text: String(request.params.input?.text_hint ?? ""),
          confidence: 0,
          fallback: true,
          notice: "No OCR model bundled; text_hint was returned unchanged.",
        },
      };
    } else if (request.method === "worker.shutdown") {
      result = { accepted: true };
      lines.close();
    } else {
      send({
        jsonrpc: "2.0",
        id: request.id,
        error: { code: -32601, message: "Method not found" },
      });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, result });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  }
});
