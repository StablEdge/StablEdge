import readline from "node:readline";
import { randomUUID } from "node:crypto";

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pendingHostCalls = new Map();

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function fail(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

function base64EncodeUtf8(text) {
  return Buffer.from(text, "utf8").toString("base64");
}

async function callHost(method, params) {
  const id = `host:${randomUUID()}`;
  const message = { jsonrpc: "2.0", id, method, params };
  process.stdout.write(`${JSON.stringify(message)}\n`);
  return new Promise((resolve, reject) => {
    pendingHostCalls.set(id, { resolve, reject });
  });
}

function buildUrlWithParams(baseUrl, params) {
  const url = new URL(baseUrl);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

function normalizeDocItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.ID ?? raw.id ?? "");
  const title = String(raw.title ?? "未命名");
  const type = String(raw.type ?? "unknown");
  if (!id) return null;
  const item = { id, title, type };
  if (raw.url) item.url = String(raw.url);
  if (raw.lastModifyTime) item.updated_at = String(raw.lastModifyTime);
  if (raw.status) item.status = String(raw.status);
  return item;
}

function normalizeTencentListResponse(parsed, limit) {
  const data = parsed?.data ?? {};
  const rawList = Array.isArray(data.list) ? data.list : [];
  const items = rawList.map(normalizeDocItem).filter(Boolean);
  const nextStart = data.next;
  const pageSize = Number.isFinite(limit) && limit > 0 ? limit : 20;
  const hasMore = typeof nextStart === "number" && items.length >= pageSize;
  return {
    items,
    next_cursor: hasMore ? String(nextStart) : null,
    has_more: hasMore,
    ret: parsed?.ret ?? 0,
    msg: parsed?.msg ?? "",
  };
}

async function hostFetchJson({ url, method, headers, bodyText, credentialRefs = [] }) {
  const result = await callHost("host.net.fetch", {
    url,
    method,
    headers,
    credential_refs: credentialRefs,
    response_type: "json",
    ...(bodyText ? { body_base64: base64EncodeUtf8(bodyText) } : {}),
  });

  const status = Number(result?.status ?? 0);
  const parsed = result?.body_type === "json" ? result.body : null;
  if (status < 200 || status >= 300) {
    throw new Error(`HTTP_${status}:${JSON.stringify(parsed ?? {})}`);
  }
  if (parsed && typeof parsed.ret === "number" && parsed.ret !== 0) {
    throw new Error(`API_${parsed.ret}:${parsed.msg ?? "request failed"}`);
  }
  return parsed ?? {};
}

async function handleOperation(operation, input) {
  if (operation === "docs.search") {
    const query = String(input.query ?? "").trim();
    const clientId = String(input.client_id ?? "").trim();
    const openId = String(input.open_id ?? "").trim();
    const folderId = String(input.folder_id ?? "").trim();
    const searchUrl = String(
      input.search_url ?? "https://docs.qq.com/openapi/drive/v2/search",
    ).trim();
    const listBaseUrl = String(
      input.list_url ?? "https://docs.qq.com/openapi/drive/v2/folders",
    ).trim();
    const start = Number(input.cursor ?? 0);
    const limit = Number(input.limit ?? 20);
    const append = Boolean(input.append);

    if (!clientId || !openId) {
      throw new Error("client_id and open_id are required");
    }

    const headers = { "Client-Id": clientId, "Open-Id": openId };
    const safeStart = Number.isFinite(start) && start >= 0 ? start : 0;
    const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 20;

    let targetUrl;
    let mode;
    if (query) {
      targetUrl = buildUrlWithParams(searchUrl, {
        keyword: query,
        start: safeStart,
        limit: safeLimit,
      });
      mode = "search";
    } else {
      const folderBase = folderId
        ? `${listBaseUrl.replace(/\/$/, "")}/${encodeURIComponent(folderId)}`
        : listBaseUrl.replace(/\/$/, "");
      targetUrl = buildUrlWithParams(folderBase, {
        sortType: "browse",
        asc: "0",
        start: safeStart,
        limit: safeLimit,
      });
      mode = "folder_list";
    }

    const parsed = await hostFetchJson({
      url: targetUrl,
      method: "GET",
      headers,
      credentialRefs: ["qqdocs-oauth"],
    });
    const page = normalizeTencentListResponse(parsed, safeLimit);
    return {
      ...page,
      query: query || null,
      mode,
      append,
      source: "qqdocs-openapi-v2",
      doc: query
        ? "https://docs.qq.com/open/document/app/openapi/v2/file/"
        : "https://docs.qq.com/open/document/app/openapi/v2/file/folders/list.html",
    };
  }

  throw new Error(`Unsupported operation: ${String(operation)}`);
}

lines.on("line", (line) => {
  try {
    const request = JSON.parse(line);
    if (!request.method && request.id) {
      const pending = pendingHostCalls.get(request.id);
      if (!pending) return;
      pendingHostCalls.delete(request.id);
      if (request.error) {
        pending.reject(new Error(String(request.error.message ?? "host call failed")));
      } else {
        pending.resolve(request.result ?? {});
      }
      return;
    }
    if (request.method === "worker.initialize") {
      respond(request.id, {
        plugin_id: request.params.plugin_id,
        worker_id: request.params.worker_id,
        protocol_version: "2.0",
        methods: ["docs.search"],
        features: ["cancel"],
        runtime_version: process.version,
      });
    } else if (request.method === "worker.health") {
      respond(request.id, { status: "ready", detail: "qqdocs openapi v2 worker" });
    } else if (request.method === "worker.invoke") {
      const operation = request.params?.operation;
      const input = request.params?.input ?? {};
      void handleOperation(operation, input)
        .then((output) => {
          respond(request.id, { output });
        })
        .catch((error) => {
          fail(request.id, -32603, error instanceof Error ? error.message : String(error));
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
