import readline from "node:readline";

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function fail(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

const ALLOWED_LANGUAGES = ["中文", "英文", "日文"];

lines.on("line", (line) => {
  try {
    const request = JSON.parse(line);
    if (request.method === "worker.initialize") {
      respond(request.id, {
        plugin_id: request.params.plugin_id,
        worker_id: request.params.worker_id,
        protocol_version: "2.0",
        methods: ["asr.request.validate"],
        features: ["cancel"],
        runtime_version: process.version,
      });
    } else if (request.method === "worker.health") {
      respond(request.id, {
        status: "ready",
        detail:
          "Fun-ASR request validation worker; model inference stays in the Host-managed service",
      });
    } else if (request.method === "worker.invoke") {
      if (request.params.operation !== "asr.request.validate") {
        fail(request.id, -32601, "Unknown operation");
        return;
      }
      const input = request.params.input ?? {};
      const language = input.language == null ? null : String(input.language);
      const hotwords = String(input.hotwords ?? "").trim();
      const errors = [];
      if (language != null && language !== "" && !ALLOWED_LANGUAGES.includes(language)) {
        errors.push("language must be one of 中文/英文/日文 or empty for auto");
      }
      if (hotwords.length > 500) errors.push("hotwords exceed 500 characters");
      respond(request.id, {
        output: {
          valid: errors.length === 0,
          errors,
          normalized: {
            language: language || null,
            itn: input.itn !== false && input.itn !== "false",
            hotwords,
          },
        },
      });
    } else if (request.method === "worker.shutdown") {
      respond(request.id, { accepted: true });
      lines.close();
    } else if (request.method !== "$/cancelRequest") {
      fail(request.id, -32601, "Method not found");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  }
});
