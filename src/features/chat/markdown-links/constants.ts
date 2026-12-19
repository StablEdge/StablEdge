/**
 * 对话 Markdown 里网址、本机路径识别的共享常量。
 *
 * 正文渲染（marked 行内扩展、行内代码）与右键菜单（`chatResourceTarget`）共用同一组
 * 字符类，避免两边对「网址 / 路径在哪里结束」各说各话。
 */

/** 整段就是一个网址（行内代码、链接文字）：带 http(s) 协议头或以 `www.` 开头，中间无空白。 */
export const BARE_WEB_URL_RE = /^(?:https?:\/\/|www\.)\S+$/i;

/** 没写协议头的 `www.` 网址补成的协议前缀（与 marked GFM 一致）。 */
export const WWW_PREFIX = "www.";
export const WWW_DEFAULT_SCHEME = "http://";

/** 网址末尾不算网址的全角标点；右键菜单与正文渲染共用。 */
export const FULLWIDTH_URL_TERMINATORS = "，。；：！？）】」』";

/** 网址末尾要剔除的标点（ASCII + 全角）。 */
export const TRAILING_URL_PUNCTUATION = new RegExp(`[),.;:!?${FULLWIDTH_URL_TERMINATORS}]+$`);

/**
 * 网址里不可能出现、出现即视为网址结束的字符：CJK 标点、全角符号、中日韩文字与弯引号。
 * marked 的 GFM 规则只认 ASCII 标点，会把「http://x.com/a。后文」整段吞进 href。
 * 代价：路径里直接写汉字（未百分号编码）的网址在汉字处截断。
 */
export const CJK_URL_STOP_CLASS =
  "\\u2014\\u2018\\u2019\\u201C\\u201D\\u2026\\u3000-\\u303F\\u3040-\\u30FF" +
  "\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uFF00-\\uFFEF";

/** 正文网址：协议头 / `www.` + 主机名 + 其余非空白、非 `<`、非 CJK 字符（参照 marked 15 url 规则）。 */
export const CJK_SAFE_URL_RE = new RegExp(
  `^(?:https?:\\/\\/|www\\.)(?:[a-zA-Z0-9\\-]+\\.?)+[^\\s<${CJK_URL_STOP_CLASS}]*`,
  "i",
);

/** 在剩余文本里找下一个可能的网址起点，供 marked 行内扩展的 `start` 切分纯文本。 */
export const URL_START_RE = /https?:\/\/|www\./i;

/**
 * marked 15 的 `_backpedal`：反复剔除末尾 ASCII 标点、未配对的右括号与 HTML 实体尾巴，
 * 直到不再变化。原样复制而非引用私有字段，marked 升级时以 `cjkUrl.test.ts` 兜底。
 */
export const URL_BACKPEDAL_RE =
  /(?:[^?!.,:;*_'"~()&]+|\([^)]*\)|&(?![a-zA-Z0-9]+;$)|[?!.,:;*_'"~)]+(?!$))+/;

/** Windows 盘符路径开头，如 `D:\`。 */
export const WINDOWS_DRIVE_HEAD_SOURCE = String.raw`[A-Za-z]:\\`;
/** Windows UNC 路径开头 `\\`；只给右键菜单用，正文不自动识别（见 `windowsPath.ts`）。 */
export const WINDOWS_UNC_HEAD_SOURCE = String.raw`\\\\`;
/** 路径段里允许的字符：除分隔符、盘符冒号、通配符、引号、尖括号、竖线与换行外的一切。 */
export const WINDOWS_PATH_CHAR_SOURCE = String.raw`[^\\/:*?"<>|\r\n]`;
/** 文件扩展名：以扩展名收口，避免把路径后面的自然语言吞进去。 */
export const WINDOWS_FILE_EXT_SOURCE = String.raw`\.[A-Za-z0-9]{1,12}`;

/** 正文路径后可选的行号后缀：`:12`、`:12:5`。 */
export const PATH_LINE_SUFFIX_SOURCE = String.raw`(?::\d+(?::\d+)?)?`;

/**
 * 正文路径必须在这里结束：行尾、空白、CJK 字符、右侧括号引号，或「ASCII 句读 + 空白 / 行尾 / CJK」。
 * 句号紧跟字母数字时属于路径本身（`a.tar.gz`），不能当结束。
 */
export const PATH_END_BOUNDARY_SOURCE = `(?=$|[\\s${CJK_URL_STOP_CLASS}]|[)\\]}>'"]|[.,;:!?](?:$|[\\s${CJK_URL_STOP_CLASS}]))`;

/**
 * 在剩余文本里找下一个可能的盘符路径起点；前面紧挨字母数字的不算（`abcD:\…`）。
 * 第 1 组是前导字符（或空串），真正起点 = `match.index + match[1].length`。不用 lookbehind：
 * macOS 12 的 WebKit 15 不支持，整段脚本会抛 SyntaxError 灰屏（mac 分支，保护清单 §36）。
 */
export const WINDOWS_DRIVE_START_RE = new RegExp(`(^|[^A-Za-z0-9])${WINDOWS_DRIVE_HEAD_SOURCE}`);

/** marked 扩展名（token 类型）。 */
export const MARKDOWN_LINK_TOKEN = {
  CJK_URL: "sdCjkUrl",
  BARE_PATH: "sdBarePath",
} as const;

/**
 * 正文裸路径渲染出的 `<a>` 上的标记属性：路径不存在时退回纯文本而不是一个点不开的链接。
 * DOMPurify 默认保留 `data-*` 属性。
 */
export const BARE_PATH_ATTR = "data-sd-bare-path";

/** 「不存在」的路径 stat 结果缓存多久（毫秒）；过期后才会再查文件系统。 */
export const PATH_KIND_MISSING_TTL_MS = 5_000;
/**
 * 路径显示为不存在后，每隔 {@link PATH_KIND_MISSING_TTL_MS} 重新 stat 的最多次数：
 * agent 常先提到路径、稍后才写出文件；限次避免历史消息里的死路径无限轮询。
 */
export const PATH_MISSING_RECHECK_LIMIT = 3;

/**
 * 路径 stat 结果最多缓存多少条（按最近使用淘汰）。每出现一个不同路径就多一条，
 * 长时间使用后会无界增长；一屏回复里的路径远少于这个数，淘汰掉的再查一次即可。
 */
export const PATH_KIND_CACHE_MAX_ENTRIES = 500;
/**
 * 站点图标最多缓存多少个 origin（按最近使用淘汰）。图标以 data URL 常驻内存，
 * 单个最多 512 KB，随访问过的站点数增长；淘汰掉的下次挂载时重抓。
 */
export const SITE_FAVICON_CACHE_MAX_ENTRIES = 200;
