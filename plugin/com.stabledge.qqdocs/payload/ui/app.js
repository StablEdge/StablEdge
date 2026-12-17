const contextEl = document.querySelector("#context");
const outputEl = document.querySelector("#output");
const clientIdEl = document.querySelector("#client-id");
const openIdEl = document.querySelector("#open-id");
const listUrlEl = document.querySelector("#list-url");
const searchUrlEl = document.querySelector("#search-url");
const folderIdEl = document.querySelector("#folder-id");
const queryEl = document.querySelector("#query");

const state = {
  version: 2,
  config: {
    client_id: "",
    open_id: "",
    folder_id: "",
    list_url: "https://docs.qq.com/openapi/drive/v2/folders",
    search_url: "https://docs.qq.com/openapi/drive/v2/search",
  },
  last_query: "",
  docs: [],
  pagination: { next_cursor: null, has_more: false },
  last_error: "",
};

function writeLog(title, data) {
  outputEl.textContent = `${title}\n${JSON.stringify(data, null, 2)}`;
}

function sanitizeConfig(input) {
  return {
    client_id: String(input?.client_id ?? "").trim(),
    open_id: String(input?.open_id ?? "").trim(),
    folder_id: String(input?.folder_id ?? "").trim(),
    list_url: String(input?.list_url ?? "https://docs.qq.com/openapi/drive/v2/folders").trim(),
    search_url: String(input?.search_url ?? "https://docs.qq.com/openapi/drive/v2/search").trim(),
  };
}

function render() {
  clientIdEl.value = state.config.client_id;
  openIdEl.value = state.config.open_id;
  folderIdEl.value = state.config.folder_id;
  listUrlEl.value = state.config.list_url;
  searchUrlEl.value = state.config.search_url;
  queryEl.value = state.last_query;
}

async function publish() {
  await window.stabledgePlugin.context.publish({
    kind: "qq-docs",
    version: state.version,
    config_summary: {
      has_client_id: Boolean(state.config.client_id),
      has_open_id: Boolean(state.config.open_id),
      oauth_managed_by_host: true,
    },
    last_query: state.last_query,
    docs: state.docs,
    pagination: state.pagination,
    last_error: state.last_error,
    available_actions: {
      config_set: {
        payload: {
          client_id: "string",
          open_id: "string",
          folder_id: "string?",
          list_url: "string?",
          search_url: "string?",
        },
      },
      docs_search: {
        payload: { query: "string?", cursor: "string?", append: "boolean?" },
      },
    },
  });
}

async function persist(bump = true) {
  if (bump) state.version += 1;
  // v2 deliberately rewrites the legacy object without access/refresh/client secret.
  // Existing plaintext is not migrated into Host storage; users authorize again.
  await window.stabledgePlugin.storage.set("qqdocs.state", state);
  await publish();
  await window.stabledgePlugin.ui.setDirty(false);
  render();
}

async function invokeWorker(operation, input) {
  const result = await window.stabledgePlugin.worker.invoke(
    { worker_id: "main" },
    operation,
    input,
  );
  return result?.output ?? result;
}

async function setConfig(config, bump = true) {
  state.config = sanitizeConfig(config);
  state.last_error = "";
  await persist(bump);
}

async function searchDocs(query, options = {}) {
  const normalized = String(query ?? state.last_query ?? "").trim();
  const append = Boolean(options.append);
  const cursor = append ? state.pagination.next_cursor : (options.cursor ?? "0");
  const output = await invokeWorker("docs.search", {
    client_id: state.config.client_id,
    open_id: state.config.open_id,
    folder_id: state.config.folder_id,
    list_url: state.config.list_url,
    search_url: state.config.search_url,
    query: normalized || undefined,
    cursor,
    append,
    limit: 20,
  });
  state.last_query = normalized;
  const pageItems = Array.isArray(output?.items) ? output.items : [];
  state.docs = append ? [...state.docs, ...pageItems] : pageItems;
  state.pagination = {
    next_cursor: output?.next_cursor ?? null,
    has_more: Boolean(output?.has_more),
  };
  state.last_error = "";
  await persist();
  writeLog(append ? "已加载更多文档" : "文档查询结果", {
    item_count: state.docs.length,
    next_cursor: state.pagination.next_cursor,
    has_more: state.pagination.has_more,
    items: pageItems,
  });
}

async function initialize() {
  const host = await window.stabledgePlugin.ready();
  contextEl.textContent = `${host.plugin_id} / ${host.workspace_id} / ${host.placement}`;
  const saved = await window.stabledgePlugin.storage.get("qqdocs.state");
  if (saved && typeof saved === "object") {
    state.config = sanitizeConfig(saved.config);
    state.last_query = String(saved.last_query ?? "");
    state.docs = Array.isArray(saved.docs) ? saved.docs : [];
    state.pagination =
      saved.pagination && typeof saved.pagination === "object"
        ? {
            next_cursor: saved.pagination.next_cursor ?? null,
            has_more: Boolean(saved.pagination.has_more),
          }
        : { next_cursor: null, has_more: false };
  }
  render();
  await persist(false);
  writeLog("插件已初始化", {
    note: "OAuth 会话由 Host Keyring 托管。旧 KV 中的明文不会迁移，请重新授权。",
    doc: "https://docs.qq.com/open/document/app/",
  });
}

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", initialize, { once: true });

document.querySelector("#save-config").addEventListener("click", () => {
  void setConfig({
    client_id: clientIdEl.value,
    open_id: openIdEl.value,
    folder_id: folderIdEl.value,
    list_url: listUrlEl.value,
    search_url: searchUrlEl.value,
  });
});

document.querySelector("#list-docs").addEventListener("click", () => {
  void searchDocs(queryEl.value, { append: false });
});

document.querySelector("#load-more-docs").addEventListener("click", () => {
  void searchDocs(queryEl.value, { append: true });
});

window.addEventListener("input", () => {
  void window.stabledgePlugin.ui.setDirty(true);
});

window.stabledgePlugin.events.on("agent.custom", (event) => {
  const action = event?.event;
  const payload = event?.payload ?? {};
  void (async () => {
    try {
      if (action === "config_set") {
        await setConfig(payload);
      } else if (action === "docs_search") {
        await searchDocs(payload.query, {
          append: Boolean(payload.append),
          cursor: payload.cursor,
        });
      } else {
        writeLog("忽略未知 action", { action, payload });
      }
    } catch (error) {
      state.last_error = error instanceof Error ? error.message : String(error);
      await persist();
      writeLog("操作失败", { action, error: state.last_error });
    }
  })();
});
