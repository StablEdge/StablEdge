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
        methods: ["tts.request.validate"],
        features: ["cancel"],
        runtime_version: process.version,
      });
    } else if (request.method === "worker.health") {
      respond(request.id, {
        status: "ready",
        detail:
          "IndexTTS request validation worker; model inference stays in the user-managed service",
      });
    } else if (request.method === "worker.invoke") {
      if (request.params.operation !== "tts.request.validate") {
        fail(request.id, -32601, "Unknown operation");
        return;
      }
      const input = request.params.input ?? {};
      const text = String(input.text ?? "").trim();
      const emotionMode = String(input.emotion_mode ?? "speaker");
      const duration = input.target_duration_seconds;
      const errors = [];
      if (!text) errors.push("text is required");
      if (text.length > 5000) errors.push("text exceeds 5000 characters");
      if (!["speaker", "audio", "text"].includes(emotionMode)) {
        errors.push("emotion_mode must be speaker, audio, or text");
      }
      if (emotionMode === "text" && !String(input.emotion_text ?? "").trim()) {
        errors.push("emotion_text is required for text emotion mode");
      }
      if (
        duration != null &&
        (!Number.isFinite(Number(duration)) || Number(duration) < 0.5 || Number(duration) > 600)
      ) {
        errors.push("target_duration_seconds must be between 0.5 and 600");
      }
      respond(request.id, {
        output: {
          valid: errors.length === 0,
          errors,
          normalized: {
            emotion_mode: emotionMode,
            emotion_alpha: Math.max(0, Math.min(1, Number(input.emotion_alpha ?? 0.65))),
            target_duration_seconds: duration == null ? null : Number(duration),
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
