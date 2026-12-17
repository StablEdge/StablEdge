import readline from "node:readline";

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

lines.on("line", (line) => {
  const request = JSON.parse(line);
  if (!request.id) return;
  if (request.method === "worker.initialize") {
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        plugin_id: request.params.plugin_id,
        worker_id: request.params.worker_id,
        protocol_version: "2.0",
        methods: ["example.echo"],
        features: ["cancel"],
        runtime_version: process.version,
      },
    });
  } else if (request.method === "worker.health") {
    send({ jsonrpc: "2.0", id: request.id, result: { status: "ready" } });
  } else if (request.method === "worker.invoke" && request.params.operation === "example.echo") {
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: { output: { value: request.params.input?.value ?? null } },
    });
  } else if (request.method === "worker.shutdown") {
    send({ jsonrpc: "2.0", id: request.id, result: { accepted: true } });
    lines.close();
  } else {
    send({
      jsonrpc: "2.0",
      id: request.id,
      error: { code: -32601, message: "Method not found" },
    });
  }
});
