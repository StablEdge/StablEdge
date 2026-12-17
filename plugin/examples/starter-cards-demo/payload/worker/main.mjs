import readline from "node:readline";

/**
 * 示例卡演示 Worker：只实现宿主调用的两个 `starter.*` 方法（都列在 host_only_methods 里）。
 * - starter.list：动态卡，参数只有 { locale }；宿主超时 1.5 秒，所以这里不做任何 I/O。
 * - starter.open_last：「打开插件」卡，参数 { card_id, locale }；返回 opens 请宿主打开面板。
 */
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

const METHOD_NOT_FOUND = -32601;
/** 动态卡 12 小时后过期，过期后宿主不再展示这批卡，等下一次拉取。 */
const DYNAMIC_TTL_MS = 12 * 60 * 60 * 1000;

const DYNAMIC_TEXT = {
  "zh-CN": {
    label: "把这周的灵感挑三条写成提纲",
    prompt: "从我这周记下的灵感里挑三条最值得做的，各写一段提纲：目标、第一步、需要的资料。",
  },
  "en-US": {
    label: "Outline three ideas from this week",
    prompt:
      "Pick the three ideas from this week most worth pursuing and write a short outline for each: goal, first step, and what I need.",
  },
};

function textFor(locale) {
  if (DYNAMIC_TEXT[locale]) return DYNAMIC_TEXT[locale];
  return locale?.startsWith("zh") ? DYNAMIC_TEXT["zh-CN"] : DYNAMIC_TEXT["en-US"];
}

function starterList(input) {
  const text = textFor(input?.locale);
  return {
    cards: [
      {
        id: "weekly-ideas",
        label: text.label,
        prompt: text.prompt,
        priority: 50,
        background: {
          light: { image: "payload/resources/cards/ideas-light.png" },
          dark: { image: "payload/resources/cards/ideas-dark.png" },
          position: "right",
        },
      },
    ],
    expires_at: Date.now() + DYNAMIC_TTL_MS,
  };
}

const OPERATIONS = {
  "starter.list": starterList,
  "starter.open_last": () => ({ opens: { kind: "workspace", id: "main" } }),
};

lines.on("line", (line) => {
  try {
    const request = JSON.parse(line);
    if (request.method === "$/cancelRequest") return;
    let result;
    if (request.method === "worker.initialize") {
      result = {
        plugin_id: request.params.plugin_id,
        worker_id: request.params.worker_id,
        protocol_version: "2.0",
        methods: Object.keys(OPERATIONS),
        features: [],
        runtime_version: process.version,
      };
    } else if (request.method === "worker.health") {
      result = { status: "ok" };
    } else if (request.method === "worker.invoke") {
      const operation = OPERATIONS[request.params.operation];
      if (!operation) {
        fail(request.id, METHOD_NOT_FOUND, "Unknown operation");
        return;
      }
      // 协议层应答包一层 output；宿主剥掉后，业务结果才是 {cards, expires_at} / {opens}。
      result = { output: operation(request.params.input) };
    } else if (request.method === "worker.shutdown") {
      result = { accepted: true };
      lines.close();
    } else {
      fail(request.id, METHOD_NOT_FOUND, "Method not found");
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, result });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  }
});
