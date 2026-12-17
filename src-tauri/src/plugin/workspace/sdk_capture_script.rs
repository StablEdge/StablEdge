use crate::plugin::generated_workspace_protocol::{events, methods};

pub(super) fn render() -> String {
    format!(
        r#"async function captureProvider(providerId) {{
  const provider = captureProviders.get(providerId);
  if (!provider) throw Object.assign(new Error(`Capture provider not registered: ${{providerId}}`), {{
    code: "PLUGIN_CAPTURE_FAILED", retryable: true
  }});
  const output = await provider();
  const blob = output instanceof Blob ? output : output && output.blob;
  if (!(blob instanceof Blob) || blob.type !== "image/png") {{
    throw Object.assign(new Error("Capture provider must return a PNG Blob"), {{
      code: "PLUGIN_CAPTURE_FAILED", retryable: false
    }});
  }}
  const ref = await blobStorage.put(blob, {{ media_type: "image/png", filename: `${{providerId}}.png` }});
  return {{
    ref,
    width: Number(output && output.width) || 1,
    height: Number(output && output.height) || 1
  }};
}}
events.on("{host_capture_requested}", async (payload) => {{
  try {{
    const captured = await captureProvider(payload.provider_id);
    await request("{ui_capture_complete}", {{
      request_id: payload.request_id,
      provider_id: payload.provider_id,
      blob_id: captured.ref.blob_id,
      width: captured.width,
      height: captured.height,
      thread_id: payload.thread_id
    }});
  }} catch (error) {{
    events.emit("host.capture_failed", {{
      request_id: payload && payload.request_id,
      message: String(error && error.message || error).slice(0, 500)
    }}).catch(() => {{}});
  }}
}});
const captureApi = Object.freeze({{
  register(providerId, provider) {{
    if (!/^[a-z][a-z0-9._-]{{0,47}}$/.test(providerId) || typeof provider !== "function") {{
      throw new TypeError("Invalid capture provider");
    }}
    captureProviders.set(providerId, provider);
    return () => captureProviders.delete(providerId);
  }},
  capture: captureProvider
}});
const agentApi = Object.freeze({{
  trigger: async (options) => {{
    const message = typeof options === "string" ? options : options && options.message;
    const providerId = options && options.capture_provider_id;
    const captured = providerId ? await captureProvider(providerId) : null;
    return request("{agent_trigger}", {{
      message,
      capture_provider_id: providerId,
      capture_blob_id: captured && captured.ref.blob_id
    }});
  }},
  request: legacyAgent.request,
  subscribe: legacyAgent.subscribe,
  lite: agentLiteApi
}});"#,
        host_capture_requested = events::HOST_CAPTURE_REQUESTED,
        ui_capture_complete = methods::UI_CAPTURE_COMPLETE,
        agent_trigger = methods::AGENT_TRIGGER,
    )
}
