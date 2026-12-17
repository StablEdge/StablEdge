// Me 终端版端到端自检用的本地假 OpenAI 兼容服务（scripts/check-me-tui-e2e.mjs）。
//
// 只听 127.0.0.1 的随机端口，不连外网、不要真 Key：
//   GET  <base>/models            → 一个模型 FAKE_MODEL
//   POST <base>/chat/completions  → 固定回 FAKE_REPLY（stream=true 时按 SSE 分块，带 usage）
//   POST <base>/responses         → 同上，Responses 形（核心改走这条时也能回）
// 每个请求记下方法、路径、Authorization、请求体里的 model，给自检核对「Key 和模型真的发到了上游」。
// 其他路径回 404，并记下来（自检失败时打印，方便看核心到底打了哪条）。

import http from "node:http";

/** 假服务唯一的模型（上游名）。 */
export const FAKE_MODEL = "se-e2e-echo";
/** 假服务固定的回复；自检要在终端版的输出里看到它。 */
export const FAKE_REPLY = "SE-E2E-PONG";
/** 假服务的路径前缀（base_url = http://127.0.0.1:<port>/v1）。 */
export const FAKE_PREFIX = "/v1";
const MAX_BODY = 8 * 1024 * 1024;
const USAGE = Object.freeze({ prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) reject(new Error("body too large"));
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

function sse(res, frames) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  for (const frame of frames) {
    const { event, data } = frame;
    if (event) res.write(`event: ${event}\n`);
    res.write(`data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
  }
  res.end();
}

/** chat/completions 的应答（非流式）。 */
export function chatCompletion(model) {
  return {
    id: "chatcmpl-se-e2e",
    object: "chat.completion",
    created: 0,
    model,
    choices: [
      { index: 0, message: { role: "assistant", content: FAKE_REPLY }, finish_reason: "stop" },
    ],
    usage: USAGE,
  };
}

/** chat/completions 的 SSE 帧（流式）：一块正文、一块结束带 usage、[DONE]。 */
export function chatCompletionChunks(model) {
  const base = { id: "chatcmpl-se-e2e", object: "chat.completion.chunk", created: 0, model };
  return [
    {
      data: {
        ...base,
        choices: [
          { index: 0, delta: { role: "assistant", content: FAKE_REPLY }, finish_reason: null },
        ],
      },
    },
    { data: { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: USAGE } },
    { data: "[DONE]" },
  ];
}

/** Responses API 的应答（非流式）。 */
export function responsesResult(model) {
  return {
    id: "resp_se_e2e",
    object: "response",
    created_at: 0,
    status: "completed",
    model,
    output: [
      {
        type: "message",
        id: "msg_se_e2e",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: FAKE_REPLY, annotations: [] }],
      },
    ],
    usage: { input_tokens: 8, output_tokens: 2, total_tokens: 10 },
  };
}

/** Responses API 的 SSE 帧（流式）。 */
export function responsesEvents(model) {
  const done = responsesResult(model);
  const created = { ...done, status: "in_progress", output: [] };
  return [
    { event: "response.created", data: { type: "response.created", response: created } },
    {
      event: "response.output_text.delta",
      data: {
        type: "response.output_text.delta",
        item_id: "msg_se_e2e",
        output_index: 0,
        content_index: 0,
        delta: FAKE_REPLY,
      },
    },
    { event: "response.completed", data: { type: "response.completed", response: done } },
  ];
}

/**
 * 起假服务。返回 `{ baseUrl, origin, requests, close() }`；`requests` 是收到的请求记录
 * `{method, path, auth, model, stream}`（Authorization 原样记下，只在本进程内核对，不打印）。
 */
export async function startFakeOpenAI() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    // 先记下（读正文卡住时也看得到打了哪条），读完正文再补模型和是否流式。
    const record = {
      method: req.method,
      path: url.pathname,
      auth: req.headers.authorization ?? "",
      model: null,
      stream: false,
      headers: ["content-length", "transfer-encoding", "content-encoding", "expect"]
        .filter((h) => req.headers[h] !== undefined)
        .map((h) => `${h}=${req.headers[h]}`)
        .join(","),
    };
    requests.push(record);
    const raw = req.method === "POST" ? await readBody(req).catch(() => "") : "";
    const body = parseJson(raw) ?? {};
    const model = typeof body.model === "string" ? body.model : FAKE_MODEL;
    record.model = body.model ?? null;
    record.stream = body.stream === true;
    record.bodyBytes = Buffer.byteLength(raw);
    const route = `${req.method} ${url.pathname.replace(/\/+$/, "")}`;
    switch (route) {
      case `GET ${FAKE_PREFIX}/models`:
        return sendJson(res, 200, {
          object: "list",
          data: [{ id: FAKE_MODEL, object: "model", created: 0, owned_by: "se-e2e" }],
        });
      case `POST ${FAKE_PREFIX}/chat/completions`:
        return record.stream
          ? sse(res, chatCompletionChunks(model))
          : sendJson(res, 200, chatCompletion(model));
      case `POST ${FAKE_PREFIX}/responses`:
        return record.stream
          ? sse(res, responsesEvents(model))
          : sendJson(res, 200, responsesResult(model));
      default:
        return sendJson(res, 404, { error: { message: `no route ${route}`, type: "not_found" } });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    baseUrl: `${origin}${FAKE_PREFIX}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** 收到的请求里有没有带着这把 Key、请求这个模型的对话调用（chat/completions 或 responses）。 */
export function sawChatCall(requests, key, model = FAKE_MODEL) {
  return requests.some(
    (r) =>
      r.method === "POST" &&
      /\/(chat\/completions|responses)$/.test(r.path) &&
      r.auth === `Bearer ${key}` &&
      r.model === model,
  );
}

/** 请求记录的摘要（不含 Authorization），失败时打印。 */
export function describeRequests(requests) {
  return requests.map(
    (r) =>
      `${r.method} ${r.path} model=${r.model ?? "-"} auth=${r.auth ? "yes" : "no"} stream=${r.stream}` +
      ` body=${r.bodyBytes ?? "?"} [${r.headers ?? ""}]`,
  );
}
