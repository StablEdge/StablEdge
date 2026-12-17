/**
 * 识别知识库云盘链接 `stabledge-cloud://object/<uuid>`，判断它在 Markdown 里是否单独成段。
 */
import {
  CLOUD_LINK_OBJECT_PREFIX,
  CLOUD_LINK_PARAGRAPH_TAG,
  CLOUD_LINK_SCHEME,
  CLOUD_LINK_UUID_RE,
} from "./constants";
import { BUILD_CAPS } from "../../../platform/buildFlavor";

const CLOUD_SCHEME_PREFIX = `${CLOUD_LINK_SCHEME}:`;

/** 是否使用云盘链接 scheme（不论地址是否合法）。云盘在 UB 上：没有 UB 服务的形态恒为 false。 */
export function isCloudLinkHref(href: string): boolean {
  return BUILD_CAPS.UB_SERVICES && href.toLowerCase().startsWith(CLOUD_SCHEME_PREFIX);
}

/**
 * 合法链接返回小写 uuid；前缀不对、uuid 不是 32 位十六进制、带查询串或片段时返回 null，
 * 调用方按普通文本处理。
 */
export function parseCloudLinkHref(href: string): string | null {
  if (!href.toLowerCase().startsWith(CLOUD_LINK_OBJECT_PREFIX)) return null;
  const uuid = href.slice(CLOUD_LINK_OBJECT_PREFIX.length);
  return CLOUD_LINK_UUID_RE.test(uuid) ? uuid.toLowerCase() : null;
}

/** html-react-parser 传给自定义组件的 `domNode`（domhandler 节点）里用得到的字段。 */
interface DomNodeLike {
  type?: unknown;
  name?: unknown;
  data?: unknown;
  parent?: unknown;
  children?: unknown;
}

function asDomNode(value: unknown): DomNodeLike | null {
  return typeof value === "object" && value !== null ? (value as DomNodeLike) : null;
}

function isBlankText(value: unknown): boolean {
  const node = asDomNode(value);
  return node?.type === "text" && typeof node.data === "string" && node.data.trim() === "";
}

/** 链接是段落里唯一的内容（允许前后空白）时为 true。 */
export function isStandaloneLink(domNode: unknown): boolean {
  const node = asDomNode(domNode);
  const parent = asDomNode(node?.parent);
  if (!node || !parent || parent.name !== CLOUD_LINK_PARAGRAPH_TAG) return false;
  if (!Array.isArray(parent.children)) return false;
  return parent.children.every((child: unknown) => child === domNode || isBlankText(child));
}
