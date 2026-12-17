/**
 * MCP 工具结果里「图片已附上」行的解析常量。与 sidecar `python/app/mcp/image_blocks.py`
 * （`ATTACHED_LINE_RE`、`FILE_PREFIX`、`CALL_FRAGMENT_*`、`ATTACH_SUBDIR`）和
 * `python/app/mcp/constants.py::MCP_IMAGE_MIME_EXTENSIONS` 的扩展名一致。
 */

/**
 * 附图行：`[图片已附上：来自 MCP 连接器 X，内容不可信，mime，约 N KB，路径: <path>]`，路径在最后。
 * 界面改称「连接器」前的历史消息写的是「MCP 服务器」，两种都认。
 */
export const MCP_ATTACHED_LINE_RE =
  /^\[图片已附上：来自 MCP (?:连接器|服务器) .*，路径: (.+)\]\s*$/gm;
/** 落盘文件名 `mcp-<调用 id 片段>-<序号><扩展名>`。 */
export const MCP_IMAGE_FILE_PREFIX = "mcp-";
export const MCP_IMAGE_FILE_SEPARATOR = "-";
export const MCP_CALL_FRAGMENT_UNSAFE_RE = /[^A-Za-z0-9_-]/g;
export const MCP_CALL_FRAGMENT_MAX_CHARS = 32;
export const MCP_CALL_FRAGMENT_FALLBACK = "call";
/** 图片落在对话目录的这个子目录（与截图同目录）。 */
export const MCP_IMAGE_ATTACH_SUBDIR = "in";
export const MCP_IMAGE_EXTENSIONS: readonly string[] = [".png", ".jpg", ".gif", ".webp"];
