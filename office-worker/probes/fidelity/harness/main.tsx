// 对照台入口：按查询参数加载 inspect 模型，按 DocxEditorBody 的同一棵子树渲染纸面，供无头 Edge 测量与截图。
// ?sample=<name>&view=markup|final|original&zoom=1&theme=light|dark
import { StrictMode, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DocxInspectResult } from "../../../../src/generated/commands";
import "../../../../src/shared/theme/harmonyFont.css";
import "../../../../src/index.css";
import { initI18n } from "../../../../src/i18n";
import { DocxPageRenderer } from "../../../../src/features/office-docx/ui/DocxPageRenderer";
import {
  docxSectionViews,
  sectionFirstPageOdd,
  sectionPageNumbering,
} from "../../../../src/features/office-docx/ui/docxHeaderFooter";
import { DocxPageNumberingContext } from "../../../../src/features/office-docx/ui/docxHeaderFooterLayer";
import { registerDocxFontMetrics } from "../../../../src/features/office-docx/ui/docxLayout";
import { registerDocxFontFallbacks } from "../../../../src/features/office-docx/ui/docxFontStack";
import { setDocxLineEngineEnabled } from "../../../../src/features/office-docx/linebreak/paragraphLines";
import { DocxReviewProvider } from "../../../../src/features/office-docx/ui/review/DocxReviewProvider";
import { DOCX_REVIEW_BALLOON_MODE, type DocxReviewView } from "../../../../src/features/office-docx/constants";
import { measureDocx } from "./measure";

declare global {
  interface Window {
    __docxReady?: boolean;
    __docxError?: string;
    __measureDocx?: typeof measureDocx;
  }
}

const SETTLE_FRAMES = 6;
const params = new URLSearchParams(location.search);
const sample = params.get("sample") ?? "";
const view = (params.get("view") ?? "final") as DocxReviewView;
const zoom = Number(params.get("zoom") ?? "1");
if (params.get("theme") === "dark") document.documentElement.classList.add("dark");
// ?engine=off：整体退回浏览器断行（对照新旧两条路径）。
if (params.get("engine") === "off") setDocxLineEngineEnabled(false);
// ?balloons=off：带标记视图退回行内删除线（缺省跟产品一致）。
const balloons = params.get("balloons") === "off" ? false : DOCX_REVIEW_BALLOON_MODE;

function Harness({ model }: { model: DocxInspectResult }) {
  const [counts, setCounts] = useState<number[]>([]);
  // 回调身份必须稳定且同值不更新：DocxPageRenderer 把它放在 effect 依赖里。
  const reportCount = useCallback((index: number, count: number) => {
    setCounts((prev) => {
      if (prev[index] === count) return prev;
      const next = prev.slice();
      next[index] = count;
      return next;
    });
  }, []);
  const countHandlers = useMemo(
    () => (model.sections?.length ? model.sections : [null]).map((_, i) => (count: number) => reportCount(i, count)),
    [model, reportCount],
  );
  // 与 DocxEditorBody 同一套分节视图（含各节的页眉页脚、奇偶页）。
  const sections = useMemo(() => docxSectionViews(model), [model]);
  const firstPageOdd = useMemo(() => sectionFirstPageOdd(sections, counts), [sections, counts]);
  const pageNumbering = useMemo(() => sectionPageNumbering(sections, counts), [sections, counts]);
  useEffect(() => {
    let frames = 0;
    const tick = () => {
      frames += 1;
      if (frames < SETTLE_FRAMES) requestAnimationFrame(tick);
      else void document.fonts.ready.then(() => (window.__docxReady = true));
    };
    requestAnimationFrame(tick);
  }, [counts]);
  return (
    <DocxReviewProvider model={model} view={view} balloons={balloons}>
      <div data-fidelity-scroll="" className="min-h-screen bg-surface-active">
        <div className="flex min-w-full flex-col items-center gap-6 p-6">
          {sections.map((section, index) => (
            <DocxPageNumberingContext.Provider key={index} value={pageNumbering[index]!}>
              <DocxPageRenderer
                embedded
                blocks={section.blocks}
                images={model.images}
                page={section.page}
                zoom={zoom}
                path={`${sample}.docx`}
                workspaceRoot={null}
                blockOffset={section.offset}
                chrome={section.chrome}
                firstPageOdd={firstPageOdd[index]}
                layoutSettings={model.layoutSettings}
                onParagraphChange={() => {}}
                onPageCountChange={countHandlers[index]}
              />
            </DocxPageNumberingContext.Provider>
          ))}
        </div>
      </div>
    </DocxReviewProvider>
  );
}

async function boot() {
  window.__measureDocx = measureDocx;
  try {
    await initI18n("zh-CN");
    const res = await fetch(`/__fidelity/model/${encodeURIComponent(sample)}.json`);
    const model = (await res.json()) as DocxInspectResult;
    registerDocxFontMetrics(model.fontMetrics);
    registerDocxFontFallbacks(model.fontFallbacks, model.latinFontFallbacks);
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <Harness model={model} />
      </StrictMode>,
    );
  } catch (error) {
    window.__docxError = String(error);
  }
}

void boot();
