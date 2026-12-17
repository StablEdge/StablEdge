// Worker Protocol 2.0 (NDJSON JSON-RPC over stdio). Logs go to stderr only.
import readline from "node:readline";
import { OPERATIONS } from "./ops.mjs";

const METHODS = Object.keys(OPERATIONS).sort();

function send(frame) {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const replyError = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message: String(message).slice(0, 1000) } });

async function handle(request) {
  const { id, method, params } = request;
  if (method === "worker.initialize") {
    reply(id, {
      protocol_version: "2.0",
      plugin_id: params?.plugin_id,
      worker_id: params?.worker_id,
      methods: METHODS,
      features: [],
      runtime_version: process.version
    });
    return;
  }
  if (method === "worker.health") {
    reply(id, { status: "ready" });
    return;
  }
  if (method !== "worker.invoke") {
    replyError(id, -32601, `WORKER_METHOD_NOT_FOUND:${method}`);
    return;
  }
  const operation = OPERATIONS[params?.operation];
  if (!operation) {
    replyError(id, -32000, `WORKER_METHOD_NOT_FOUND:${params?.operation}`);
    return;
  }
  try {
    const output = await operation(params?.input ?? {}, params?.context ?? {});
    reply(id, { output });
  } catch (error) {
    const message = error?.code && String(error.message).startsWith(error.code)
      ? error.message
      : `MAIL_INTERNAL_ERROR:${String(error?.message ?? error).slice(0, 200)}`;
    process.stderr.write(`[mail-assistant] ${params?.operation} failed: ${message.split(":")[0]}\n`);
    replyError(id, -32000, message);
  }
}

let queue = Promise.resolve();
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.stderr.write("[mail-assistant] ignored a non-JSON line\n");
    return;
  }
  if (typeof request?.method !== "string" || request.id === undefined) return;
  queue = queue.then(() => handle(request)).catch((error) => {
    process.stderr.write(`[mail-assistant] handler crashed: ${error?.message ?? error}\n`);
  });
});
lines.on("close", () => process.exit(0));
process.on("uncaughtException", (error) => {
  process.stderr.write(`[mail-assistant] uncaught: ${error?.code ?? ""} ${String(error?.message ?? error).slice(0, 200)}\n`);
});
