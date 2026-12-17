/**
 * 宿主只把 Security Gateway 插件 UI 端口发出的会话 URL 放进 iframe。
 *
 * 形状与 `src-tauri/src/plugin/workspace/{lifecycle,topbar_surface}.rs` 拼出的一致：
 * `http://127.0.0.1:{plugin_ui_port}/secure/plugin-ui/{token}/{entry}`。插件 HTML 的 CSP
 * 由该端口的响应头（`PLUGIN_CSP`）下发，应用 CSP 的 `frame-src` 只放行回环地址；这里再挡
 * 一层，防止调用方误把任意 URL（含 `javascript:` / `data:`）交给 sandbox iframe。
 */
const PLUGIN_UI_LOOPBACK_HOST = "127.0.0.1";
const PLUGIN_UI_PROTOCOL = "http:";
const PLUGIN_UI_PATH_PREFIX = "/secure/plugin-ui/";

export function isPluginSurfaceUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === PLUGIN_UI_PROTOCOL &&
    parsed.hostname === PLUGIN_UI_LOOPBACK_HOST &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.pathname.startsWith(PLUGIN_UI_PATH_PREFIX)
  );
}
