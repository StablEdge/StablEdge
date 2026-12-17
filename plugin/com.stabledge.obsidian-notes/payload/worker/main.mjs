/**
 * Minimal Worker 2.0 stub.
 * Required by Manifest v3 so Workspace permissions (storage.kv / agent.*) can be declared.
 * This plugin's business logic runs in the Workspace iframe; Worker has no business methods.
 */

process.stdin.setEncoding("utf8");

let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line) handleLine(line);
    newline = buffer.indexOf("\n");
  }
});

function reply(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handleLine(line) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    reply({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "parse error" },
    });
    return;
  }

  const { id, method, params } = request;
  if (method === "worker.hello") {
    reply({
      jsonrpc: "2.0",
      id,
      result: {
        protocol_version: "2.0",
        worker_id: params?.worker_id ?? "main",
        methods: ["worker.hello", "worker.ping"],
      },
    });
    return;
  }
  if (method === "worker.ping") {
    reply({ jsonrpc: "2.0", id, result: { ok: true } });
    return;
  }
  reply({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code: -32601, message: `method not found: ${String(method)}` },
  });
}

process.stderr.write("obsidian-notes worker ready\n");
