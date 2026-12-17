/**
 * 把本地 HTML 里的相对资源内联成 data URL，供 `srcdoc` 预览直接渲染。
 *
 * 预览 iframe 的来源是应用自身，读不到 `file://`；图片、样式表、CSS 里的 `url()`
 * 都按 HTML 所在目录解析后经宿主读盘内联。脚本不内联：预览为只读渲染，不执行页面脚本。
 *
 * 内联是把整个文件搬进 IPC 和 srcdoc：每个资源先 stat，单个超过
 * {@link HTML_INLINE_RESOURCE_MAX_BYTES}、或累计超过 {@link HTML_INLINE_TOTAL_MAX_BYTES} 的不内联，
 * 保留原链接（预览里按缺图 / 缺样式处理），避免大素材把 WebView 撑爆。
 */

const ABSOLUTE_REF = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;
const CSS_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;

/** 单个内联资源（图片 / 样式表 / CSS url）的字节上限。 */
export const HTML_INLINE_RESOURCE_MAX_BYTES = 5 * 1024 * 1024;
/** 一次预览累计内联的字节上限（按原始大小计，同一路径只计一次）。 */
export const HTML_INLINE_TOTAL_MAX_BYTES = 50 * 1024 * 1024;

export interface HtmlInlineReaders {
  readDataUrl: (path: string) => Promise<string>;
  readText: (path: string) => Promise<string>;
  /** 文件字节数；用来在读之前判断是否超限。 */
  statSize: (path: string) => Promise<number>;
}

/** 超限或 stat 失败时抛出，调用方按“读不到”处理、保留原引用。 */
class InlineBudgetExceeded extends Error {}

export function parentDir(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(0, cut) : "";
}

/** 相对引用 → 本机绝对路径；远程、data:、锚点与站点根路径返回 null（保持原样）。 */
export function resolveLocalRef(baseDir: string, ref: string): string | null {
  const trimmed = ref.trim();
  if (!trimmed || ABSOLUTE_REF.test(trimmed) || trimmed.startsWith("/")) return null;
  const clean = trimmed.split(/[?#]/)[0];
  if (!clean) return null;
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // 非法转义按原文处理。
  }
  const sep = baseDir.includes("\\") ? "\\" : "/";
  const parts = baseDir.split(/[\\/]/);
  for (const segment of decoded.split(/[\\/]/)) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length > 1) parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join(sep);
}

type BudgetedReaders = Omit<HtmlInlineReaders, "statSize"> & {
  /** 尝试读过的本地文件（含超限、读不到的：它们出现或变小后也要重新内联）。 */
  touched: () => string[];
};

/** 内联结果：页面文档 + 内联时依赖的本地文件。 */
export interface InlinedHtml {
  html: string;
  deps: string[];
}

/**
 * 给读取加上预算与去重：同一路径只 stat / 读一次、只计一次预算。
 * stat 之后的“判断 + 记账”是同步的，并发任务不会一起穿过总量上限。
 */
function budgeted(readers: HtmlInlineReaders): BudgetedReaders {
  let used = 0;
  const admitted = new Map<string, Promise<void>>();
  const admit = (path: string): Promise<void> => {
    let gate = admitted.get(path);
    if (!gate) {
      gate = readers.statSize(path).then((size) => {
        if (size > HTML_INLINE_RESOURCE_MAX_BYTES || used + size > HTML_INLINE_TOTAL_MAX_BYTES) {
          throw new InlineBudgetExceeded(path);
        }
        used += size;
      });
      admitted.set(path, gate);
    }
    return gate;
  };
  const data = new Map<string, Promise<string>>();
  const text = new Map<string, Promise<string>>();
  return {
    touched: () => [...admitted.keys()],
    readDataUrl: (path) => {
      if (!data.has(path))
        data.set(
          path,
          admit(path).then(() => readers.readDataUrl(path)),
        );
      return data.get(path)!;
    },
    readText: (path) => {
      if (!text.has(path))
        text.set(
          path,
          admit(path).then(() => readers.readText(path)),
        );
      return text.get(path)!;
    },
  };
}

async function inlineCssUrls(
  css: string,
  baseDir: string,
  readers: BudgetedReaders,
): Promise<string> {
  const refs = new Map<string, string>();
  for (const match of css.matchAll(CSS_URL)) {
    const local = resolveLocalRef(baseDir, match[2]);
    if (!local || refs.has(match[2])) continue;
    try {
      refs.set(match[2], await readers.readDataUrl(local));
    } catch {
      // 读不到的资源保持原引用，浏览器按缺图处理。
    }
  }
  if (refs.size === 0) return css;
  return css.replace(CSS_URL, (whole, _quote: string, ref: string) =>
    refs.has(ref) ? `url("${refs.get(ref)}")` : whole,
  );
}

export async function inlineHtmlResources(
  html: string,
  htmlPath: string,
  rawReaders: HtmlInlineReaders,
): Promise<string> {
  return (await inlineHtmlResourcesWithDeps(html, htmlPath, rawReaders)).html;
}

/** 同 {@link inlineHtmlResources}，另外返回内联时读过（或试图读）的本地文件列表。 */
export async function inlineHtmlResourcesWithDeps(
  html: string,
  htmlPath: string,
  rawReaders: HtmlInlineReaders,
): Promise<InlinedHtml> {
  const readers = budgeted(rawReaders);
  const baseDir = parentDir(htmlPath);
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tasks: Promise<void>[] = [];

  const inlineAttr = (selector: string, attr: string) => {
    doc.querySelectorAll(selector).forEach((el) => {
      const local = resolveLocalRef(baseDir, el.getAttribute(attr) ?? "");
      if (!local) return;
      tasks.push(
        readers
          .readDataUrl(local)
          .then((url) => el.setAttribute(attr, url))
          .catch(() => undefined),
      );
    });
  };
  inlineAttr("img[src]", "src");
  inlineAttr("source[src]", "src");
  inlineAttr("video[poster]", "poster");
  inlineAttr("link[rel~='icon'][href]", "href");

  doc.querySelectorAll("link[rel~='stylesheet'][href]").forEach((link) => {
    const local = resolveLocalRef(baseDir, link.getAttribute("href") ?? "");
    if (!local) return;
    tasks.push(
      readers
        .readText(local)
        .then((css) => inlineCssUrls(css, parentDir(local), readers))
        .then((css) => {
          const style = doc.createElement("style");
          style.textContent = css;
          link.replaceWith(style);
        })
        .catch(() => undefined),
    );
  });
  doc.querySelectorAll("style").forEach((style) => {
    tasks.push(
      inlineCssUrls(style.textContent ?? "", baseDir, readers).then((css) => {
        style.textContent = css;
      }),
    );
  });
  doc.querySelectorAll("[style]").forEach((el) => {
    tasks.push(
      inlineCssUrls(el.getAttribute("style") ?? "", baseDir, readers).then((css) =>
        el.setAttribute("style", css),
      ),
    );
  });

  await Promise.all(tasks);
  return {
    html: `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`,
    deps: readers.touched(),
  };
}
