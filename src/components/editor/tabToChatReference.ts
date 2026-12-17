/**
 * 「编辑器标签 → 聊天输入框」的载荷换算：一个标签拖进输入框后应该变成什么。
 *
 * - 文件标签（代码 / 文本 / 图片 / Office / CSV / 不支持预览的任意文件）→ 本地路径，
 *   走既有文件附件通道（图片会被复制为不可变附件，其余作路径 chip）；
 * - 浏览器标签 → 网页引用（URL + 标题 + favicon）；
 * - 子代理标签 → 子代理引用（worker id + 任务摘要）；
 * - 主页标签 → 不可拖入（没有可指向的内容）。
 *
 * 纯函数，不触达 store / DOM，便于单测覆盖每一种标签。
 */
import type { ContextReference } from "../../entities/chat";
import { buildContextReference } from "../Chat/chatInput/contextReference";
import { isBrowserTab, isFileTab, isSubAgentTab, type EditorTab } from "../../stores/editorTabs";

export type TabChatPayload = { paths: string[] } | { refs: ContextReference[] };

/** 浏览器标签只有真实可打开的 http(s) 地址才值得引用；空白页 / 内部页跳过。 */
function isReferenceableUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

/**
 * `file://` 预览页（本地 HTML）反解成 OS 绝对路径（`absolutePathToFileUrl` 的逆向）：
 * 这类标签对 agent 更有用的是文件本身，而不是一个它打不开的 `file:` URL。
 * 非 `file:` 或解析失败返回 null。
 */
export function fileUrlToAbsolutePath(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "file:") return null;
  const decoded = decodeURIComponent(parsed.pathname);
  // Windows：`/D:/a/b.html` → `D:\a\b.html`；POSIX 保持 `/a/b.html`。
  if (/^\/[a-zA-Z]:\//.test(decoded)) return decoded.slice(1).replace(/\//g, "\\");
  return decoded || null;
}

export function chatPayloadFromEditorTab(tab: EditorTab): TabChatPayload | null {
  if (isFileTab(tab)) {
    return tab.path ? { paths: [tab.path] } : null;
  }
  if (isBrowserTab(tab)) {
    const localPath = fileUrlToAbsolutePath(tab.url);
    if (localPath) return { paths: [localPath] };
    if (!isReferenceableUrl(tab.url)) return null;
    const ref = buildContextReference({
      kind: "web_page",
      title: tab.title || tab.url,
      target: tab.url,
      icon: tab.favicon,
    });
    return ref ? { refs: [ref] } : null;
  }
  if (isSubAgentTab(tab)) {
    const ref = buildContextReference({
      kind: "sub_agent",
      title: tab.title || tab.workerId,
      target: tab.workerId,
    });
    return ref ? { refs: [ref] } : null;
  }
  return null;
}
