import readline from "node:readline";

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function fail(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

lines.on("line", (line) => {
  try {
    const request = JSON.parse(line);
    if (request.method === "worker.initialize") {
      respond(request.id, {
        plugin_id: request.params.plugin_id,
        worker_id: request.params.worker_id,
        protocol_version: "2.0",
        methods: ["example.echo"],
        features: ["cancel"],
        runtime_version: process.version,
      });
    } else if (request.method === "worker.health") {
      respond(request.id, { status: "ready", detail: "minimal sandbox worker" });
    } else if (request.method === "worker.invoke") {
      respond(request.id, {
        output: {
          operation: request.params.operation,
          input: request.params.input,
          fallback: true,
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
