/**
 * PKG Distribution XML 的架构 / 系统版本限制（纯函数，pkg-macos.mjs 用，单测见同名 .test.mjs）。
 *
 * `productbuild --synthesize` 生成的 Distribution 默认写
 * `<options ... hostArchitectures="x86_64,arm64"/>`（0.3.x 的 arm 包实测如此），Intel 机器也能
 * 装上 Apple 芯片包、装完打不开。这里按目标架构改成单一值，并加
 * `<allowed-os-versions><os-version min="..."/></allowed-os-versions>`，让低于最低版本的系统
 * 在安装器里直接被拒（与 .app 的 LSMinimumSystemVersion 同值，见保护清单 §38）。
 */

const ROOT_OPEN_RE = /<installer-gui-script\b[^>]*>/;
const OPTIONS_RE = /<options\b([^>]*?)(\/?)>/;
const HOST_ARCH_ATTR_RE = /\shostArchitectures="[^"]*"/;
const ALLOWED_OS_RE = /\s*<allowed-os-versions\b[\s\S]*?<\/allowed-os-versions>/g;

/**
 * @param {string} xml productbuild --synthesize 的输出
 * @param {{ hostArchitectures: string; minOsVersion: string }} opts
 * @returns {string}
 */
export function restrictDistribution(xml, { hostArchitectures, minOsVersion }) {
  if (!/^[a-z0-9_]+$/.test(hostArchitectures)) {
    throw new Error(`hostArchitectures 非法：${hostArchitectures}`);
  }
  if (!/^\d+(\.\d+){0,2}$/.test(minOsVersion)) {
    throw new Error(`minOsVersion 非法：${minOsVersion}`);
  }
  const rootMatch = ROOT_OPEN_RE.exec(xml);
  if (!rootMatch) throw new Error("Distribution 缺少 <installer-gui-script> 根元素");

  let out = xml.replace(ALLOWED_OS_RE, "");
  const archAttr = ` hostArchitectures="${hostArchitectures}"`;
  if (OPTIONS_RE.test(out)) {
    out = out.replace(OPTIONS_RE, (_m, attrs, selfClose) => {
      const next = HOST_ARCH_ATTR_RE.test(attrs)
        ? attrs.replace(HOST_ARCH_ATTR_RE, archAttr)
        : `${attrs}${archAttr}`;
      return `<options${next}${selfClose}>`;
    });
  } else {
    out = out.replace(ROOT_OPEN_RE, (open) => `${open}\n    <options${archAttr}/>`);
  }
  out = out.replace(
    ROOT_OPEN_RE,
    (open) =>
      `${open}\n    <allowed-os-versions>\n        <os-version min="${minOsVersion}"/>\n    </allowed-os-versions>`,
  );
  return out;
}

/** 读回校验：恰好一个 hostArchitectures 且等于期望值、min 版本存在。 */
export function verifyDistribution(xml, { hostArchitectures, minOsVersion }) {
  const archs = [...xml.matchAll(/hostArchitectures="([^"]*)"/g)].map((m) => m[1]);
  if (archs.length !== 1 || archs[0] !== hostArchitectures) {
    return `hostArchitectures 应为唯一的 "${hostArchitectures}"，实际 ${JSON.stringify(archs)}`;
  }
  const mins = [...xml.matchAll(/<os-version\s+min="([^"]*)"/g)].map((m) => m[1]);
  if (mins.length !== 1 || mins[0] !== minOsVersion) {
    return `allowed-os-versions min 应为 "${minOsVersion}"，实际 ${JSON.stringify(mins)}`;
  }
  return null;
}
