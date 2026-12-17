//! 注入插件 iframe 的 SDK 脚本模板。
//!
//! 单独成文件有两个原因：一是这段 JS 是插件侧唯一可用的宿主 API 面，改动需要
//! 独立评审；二是它体量大，与 assets.rs 的取文件逻辑混在一起会顶破插件运行时
//! 350 行上限。

use crate::plugin::generated_workspace_protocol::{events, methods};

/// 渲染 SDK 源码；`context` 是注入到 iframe 的会话上下文 JSON。
pub(super) fn render(context: &serde_json::Value) -> String {
    format!(
        r#"(() => {{
const context = {context};
const listeners = new Map();
const captureProviders = new Map();
{request_script}
function reportCrash(reason) {{
  request("{ui_report_crash}", {{ message: String(reason || "Plugin workspace crashed").slice(0, 500) }}).catch(() => {{}});
}}
window.addEventListener("error", (event) => reportCrash(event.message));
window.addEventListener("unhandledrejection", (event) => reportCrash(event.reason));
window.addEventListener("message", (event) => {{
  const message = event.data;
  if (!message || message.protocol_version !== context.protocolVersion ||
      message.instance_id !== context.instanceId) return;
  if (message.request_id && settleBridgeReply(message)) return;
  if (message.event) {{
    for (const listener of listeners.get(message.event) || []) listener(message.payload);
  }}
}});
const events = {{
  on(name, listener) {{
    const set = listeners.get(name) || new Set();
    set.add(listener);
    listeners.set(name, set);
    return () => set.delete(listener);
  }},
  emit: (name, payload) => request("{events_emit}", {{ name, payload }})
}};
// 插件私有词条：只来自本插件包内 `ui_catalog`，与宿主 i18n 物理隔离。
const i18nState = {{ locale: "", messages: {{}} }};
function adoptI18n(payload) {{
  if (!payload || typeof payload !== "object") return;
  if (typeof payload.locale === "string") i18nState.locale = payload.locale;
  if (payload.messages && typeof payload.messages === "object") i18nState.messages = payload.messages;
}}
events.on("{host_locale_changed}", adoptI18n);
const i18n = Object.freeze({{
  get locale() {{ return i18nState.locale; }},
  t(key, fallback) {{
    const value = i18nState.messages[key];
    return typeof value === "string" ? value : (fallback === undefined ? key : fallback);
  }},
  messages: () => Object.assign({{}}, i18nState.messages),
  onChange: (listener) => events.on("{host_locale_changed}", (payload) => {{
    adoptI18n(payload);
    listener(Object.freeze({{ locale: i18nState.locale, messages: i18n.messages() }}));
  }})
}});
const legacyAgent = Object.freeze({{
  request: async () => {{
    const requestId = `legacy-${{crypto.randomUUID()}}`;
    queueMicrotask(() => {{
      const payload = {{
        request_id: requestId,
        content: "此插件使用旧版 Agent 入口。请在主对话区直接让 Agent 处理当前插件内容。"
      }};
      for (const listener of listeners.get("agent.completed") || []) listener(payload);
    }});
    return {{ request_id: requestId, migrated_to_chat: true }};
  }},
  subscribe: async () => ({{ subscribed: false, migrated_to_chat: true }})
}});
// 单条 bridge 请求上限 1 MiB（MAX_PLUGIN_BRIDGE_MESSAGE_BYTES），超限回 PAYLOAD_TOO_LARGE，
// 所以图片必须分片。128 KiB 原始字节 → 约 171 KiB base64，留足信封余量。
const BLOB_CHUNK_BYTES = 131072;
// 宿主对 bridge 限速 60 次/秒。一张 5 MiB 图要 40 片，叠加插件自身的存盘和
// 快照发布就可能触顶，所以每 32 片让出一次时间窗。
const BLOB_CHUNKS_PER_BURST = 32;
function blobToBase64(bytes) {{
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {{
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
  }}
  return btoa(binary);
}}
const blobStorage = Object.freeze({{
  async put(source, options = {{}}) {{
    const bytes = new Uint8Array(await source.arrayBuffer());
    const uploadId = await request("{storage_blob_begin}", {{
      media_type: options.media_type || source.type || "",
      total_bytes: bytes.length,
      filename: options.filename ?? (typeof source.name === "string" ? source.name : undefined)
    }});
    try {{
      let index = 0;
      for (let offset = 0; offset < bytes.length; offset += BLOB_CHUNK_BYTES) {{
        if (index > 0 && index % BLOB_CHUNKS_PER_BURST === 0) {{
          await new Promise((resolve) => setTimeout(resolve, 300));
        }}
        await request("{storage_blob_chunk}", {{
          upload_id: uploadId,
          data_base64: blobToBase64(bytes.subarray(offset, offset + BLOB_CHUNK_BYTES))
        }});
        index += 1;
      }}
      return await request("{storage_blob_commit}", {{ upload_id: uploadId }});
    }} catch (error) {{
      // 放弃的上传只占内存，会随 TTL 过期；这里主动收一下，别占满并发额度。
      await request("{storage_blob_abort}", {{ upload_id: uploadId }}).catch(() => {{}});
      throw error;
    }}
  }},
  delete: (blobId) => request("{storage_blob_delete}", {{ blob_id: blobId }}),
  list: () => request("{storage_blob_list}"),
  resolve: (blobId) => request("{storage_blob_resolve}", {{ blob_id: blobId }})
}});
// 系统对话框导出/打开。同一 `files` 命名空间可随协议扩展；
// 只调用 registry 已列出的方法，禁止臆造未发布 API。
const filesApi = Object.freeze({{
  exportBlob: (blobRef, options = {{}}) => {{
    const blobId = typeof blobRef === "string" ? blobRef : blobRef && blobRef.blob_id;
    if (typeof blobId !== "string" || !/^[0-9a-f]{{32}}$/.test(blobId)) {{
      return Promise.reject(Object.assign(new Error("blob_id must be 32 lowercase hexadecimal characters"), {{
        code: "PLUGIN_WORKSPACE_INVALID_REQUEST",
        retryable: false
      }}));
    }}
    return request("{files_export_blob}", {{
      blob_id: blobId,
      suggested_filename: typeof options.suggested_filename === "string"
        ? options.suggested_filename
        : undefined
    }});
  }},
  openFile: (options = {{}}) => request("{files_open_file}", {{
    extensions: Array.isArray(options.extensions) ? options.extensions : [],
    max_bytes: options.max_bytes,
    title: options.title
  }})
}});
{capture_script}
{surface_script}
{window_script}
Object.defineProperty(window, "stabledgePlugin", {{
  configurable: false,
  writable: false,
  value: Object.freeze({{
    ready: async () => {{
      const host = await request("{bridge_ready}");
      adoptI18n(host); applyHostTheme(host); adoptStarterView(host);
      return host;
    }},
    i18n,
    context: Object.freeze({{
      publish: (snapshot) => request("{context_publish}", {{ snapshot }})
    }}),
    agent: agentApi,
    account: accountApi,
    events: Object.freeze(events),
    storage: Object.freeze({{
      get: (key) => request("{storage_get}", {{ key }}),
      set: (key, value) => request("{storage_set}", {{ key, value }}),
      delete: (key) => request("{storage_delete}", {{ key }}),
      getUsage: () => request("{storage_usage}"),
      blob: blobStorage
    }}),
    files: filesApi,
    surface: surfaceApi, chat: chatApi, starterView: starterViewApi,
    // 所有 surface 都挂载；窗口内专属方法在面板里由宿主返回明确错误码。
    window: windowApi,
    profile: profileApi,
    // 只在 editor surface 里有效；其余位置由宿主 handler 拒绝。文档是 blob 引用，不含路径。
    editor: Object.freeze({{
      readDocument: () => request("{editor_read_document}"),
      // 只写打开时绑定的文件；需 mode=readwrite 且已授予 editor.write_document。
      async saveDocument(content) {{
        // string 按 UTF-8 编码；Blob / ArrayBuffer / TypedArray 原样写入。
        const bytes = new Uint8Array(await new Blob([content]).arrayBuffer());
        let offset = 0;
        let result = null;
        do {{
          const next = Math.min(offset + BLOB_CHUNK_BYTES, bytes.length);
          result = await request("{editor_save_document}", {{
            chunk_base64: blobToBase64(bytes.subarray(offset, next)),
            last: next >= bytes.length
          }});
          offset = next;
        }} while (offset < bytes.length);
        return result;
      }},
      onSaveRequested: (listener) => events.on("{editor_save_requested}", listener)
    }}),
    worker: Object.freeze({{
      invoke: (target, operation, input = null, options = {{}}) => {{
        const resolved = typeof target === "string" ? {{ worker_id: target }} : (target || {{}});
        return request("{worker_invoke}", {{
          worker_id: resolved.worker_id || context.defaultWorkerId,
          service_id: resolved.service_id,
          operation,
          input,
          policy: options.policy,
          timeout_ms: options.timeout_ms
        }});
      }},
      invokeCancelable: (target, operation, input = null, options = {{}}) => {{
        const resolved = typeof target === "string" ? {{ worker_id: target }} : (target || {{}});
        const requestId = crypto.randomUUID();
        return {{
          request_id: requestId,
          result: request("{worker_invoke}", {{
            worker_id: resolved.worker_id || context.defaultWorkerId,
            service_id: resolved.service_id,
            client_request_id: requestId,
            operation,
            input,
            policy: options.policy,
            timeout_ms: options.timeout_ms
          }})
        }};
      }},
      status: (requestId) => request("{worker_status}", {{ request_id: requestId }}),
      cancel: (requestId) => request("{worker_cancel}", {{ request_id: requestId }})
    }}),
    services: Object.freeze({{
      invoke: (serviceId, method, params = {{}}) => request("{host_service_invoke}", {{
        service_id: serviceId,
        method,
        params
      }})
    }}),
    net: Object.freeze({{
      fetch: (url, options = {{}}) => request("{host_service_invoke}", {{
        service_id: "{host_net_service}",
        method: "{host_net_fetch}",
        params: {{
          url,
          method: options.method || "GET",
          headers: options.headers || {{}},
          body: options.body,
          body_encoding: options.body_encoding,
          timeout_ms: options.timeout_ms,
          response_type: options.response_type,
          max_bytes: options.max_bytes
        }}
      }})
    }}),
    ui: Object.freeze({{
      setTitle: (title) => request("{ui_set_title}", {{ title }}),
      setDirty: (dirty) => request("{ui_set_dirty}", {{ dirty }}),
      requestPlacement: (placement) => request("{ui_request_placement}", {{ placement }}),
      openExternal: (url) =>
        request("{ui_open_external}", {{ url, user_activated: userActivated() }}),
      capture: captureApi,
      close: () => request("{ui_close}")
    }})
  }})
}});
function announceReady() {{
  window.dispatchEvent(new CustomEvent("stabledge:ready"));
}}
if (document.readyState === "loading") {{
  document.addEventListener("DOMContentLoaded", announceReady, {{ once: true }});
}} else {{
  announceReady();
}}
}})();"#,
        events_emit = methods::EVENTS_EMIT,
        bridge_ready = methods::BRIDGE_READY,
        context_publish = methods::CONTEXT_PUBLISH,
        storage_get = methods::STORAGE_GET,
        storage_set = methods::STORAGE_SET,
        storage_delete = methods::STORAGE_DELETE,
        storage_usage = methods::STORAGE_USAGE,
        storage_blob_begin = methods::STORAGE_BLOB_BEGIN,
        storage_blob_chunk = methods::STORAGE_BLOB_CHUNK,
        storage_blob_commit = methods::STORAGE_BLOB_COMMIT,
        storage_blob_abort = methods::STORAGE_BLOB_ABORT,
        storage_blob_delete = methods::STORAGE_BLOB_DELETE,
        storage_blob_list = methods::STORAGE_BLOB_LIST,
        storage_blob_resolve = methods::STORAGE_BLOB_RESOLVE,
        files_export_blob = methods::FILES_EXPORT_BLOB,
        files_open_file = methods::FILES_OPEN_FILE,
        editor_read_document = methods::EDITOR_READ_DOCUMENT,
        editor_save_document = methods::EDITOR_SAVE_DOCUMENT,
        editor_save_requested = events::EDITOR_SAVE_REQUESTED,
        worker_invoke = methods::WORKER_INVOKE,
        worker_status = methods::WORKER_STATUS,
        worker_cancel = methods::WORKER_CANCEL,
        host_service_invoke = methods::HOST_SERVICE_INVOKE,
        host_net_service = crate::plugin::host_net::SERVICE_ID,
        host_net_fetch = crate::plugin::host_net::METHOD_FETCH,
        ui_set_title = methods::UI_SET_TITLE,
        ui_set_dirty = methods::UI_SET_DIRTY,
        ui_request_placement = methods::UI_REQUEST_PLACEMENT,
        ui_open_external = methods::UI_OPEN_EXTERNAL,
        ui_report_crash = methods::UI_REPORT_CRASH,
        ui_close = methods::UI_CLOSE,
        host_locale_changed = events::HOST_LOCALE_CHANGED,
        request_script = super::sdk_request_script::render(),
        capture_script =
            super::sdk_agent_lite_script::prepend_to(super::sdk_capture_script::render()),
        surface_script = super::sdk_chat_script::append_to(super::sdk_surface_script::render()),
        window_script = super::sdk_theme_script::append_to(super::sdk_window_script::render()),
    )
}

#[cfg(test)]
#[path = "sdk_script_tests.rs"]
mod tests;
