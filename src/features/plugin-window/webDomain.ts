import publicSuffixes from "../../../plugin/protocol/v3/public-suffixes.json";

/**
 * 网页窗口域名条的主机拆分：把完整主机拆成「子域前缀 + 注册域（eTLD+1）+ 端口」，
 * 注册域高亮。公共后缀表与宿主 `plugin::window::web::policy`、打包脚本共用
 * `plugin/protocol/v3/public-suffixes.json`；单级顶级域一律视为公共后缀。
 */
export interface WebDomainParts {
  /** 注册域之前的子域部分（含结尾的点），没有时为空串。 */
  prefix: string;
  /** 注册域；IP 地址为其字面量。 */
  registrable: string;
  /** 非默认端口（含冒号），没有时为空串。 */
  port: string;
}

const LABEL_SEPARATOR = ".";
const PORT_SEPARATOR = ":";
const IPV6_OPEN = "[";
const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;
const MULTI_LABEL_SUFFIXES = new Set<string>(publicSuffixes.multi_label);

function splitPort(host: string): { name: string; port: string } {
  if (host.startsWith(IPV6_OPEN)) {
    const close = host.indexOf("]");
    return close < 0
      ? { name: host, port: "" }
      : { name: host.slice(0, close + 1), port: host.slice(close + 1) };
  }
  const index = host.lastIndexOf(PORT_SEPARATOR);
  return index < 0
    ? { name: host, port: "" }
    : { name: host.slice(0, index), port: host.slice(index) };
}

function suffixLabelCount(labels: string[]): number {
  for (let start = 0; start < labels.length; start += 1) {
    if (MULTI_LABEL_SUFFIXES.has(labels.slice(start).join(LABEL_SEPARATOR))) {
      return labels.length - start;
    }
  }
  return 1;
}

/** 注册域（eTLD+1）；主机本身就是公共后缀时返回 `null`，IP 返回其字面量。 */
export function registrableDomain(hostname: string): string | null {
  const name = hostname.toLowerCase().replace(/\.$/, "");
  if (name.startsWith(IPV6_OPEN) || IPV4_PATTERN.test(name)) return name;
  const labels = name.split(LABEL_SEPARATOR);
  const suffix = suffixLabelCount(labels);
  return labels.length > suffix
    ? labels.slice(labels.length - suffix - 1).join(LABEL_SEPARATOR)
    : null;
}

/** 把宿主事件里的完整主机（可带端口）拆成高亮用的三段。 */
export function splitWebHost(host: string): WebDomainParts {
  const { name, port } = splitPort(host.toLowerCase());
  const registrable = registrableDomain(name);
  if (!registrable || registrable === name) {
    return { prefix: "", registrable: name, port };
  }
  return { prefix: name.slice(0, name.length - registrable.length), registrable, port };
}
