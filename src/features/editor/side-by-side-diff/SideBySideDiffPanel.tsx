import { Suspense, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { FileEditorTab } from "../../../stores/editorStore";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import { lazyWithRetry } from "../../../utils/lazyWithRetry";
import { SIDE_BY_SIDE_DIFF_ROOT_CLASS } from "./constants";
import { createDiffHunkHandlers, type DiffHunkContext } from "./diffHunkHandlers";
import { effectiveDiffLayout, useDiffLayoutPref } from "./diffLayout";
import { useDiffViewEntry, useDiffViewStore } from "./diffViewStore";
import { DiffPanelHeader } from "./DiffPanelHeader";
import { useDiffBaseline } from "./useDiffBaseline";
import { useElementWidth } from "./useElementWidth";

// Monaco DiffEditor 与主编辑器同一个懒加载块族：只有真正打开对比视图时才拉取。
const SideBySideDiffView = lazyWithRetry(() =>
  import("./SideBySideDiffView").then((m) => ({ default: m.SideBySideDiffView })),
);

function CenteredState({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-body text-fg-muted">
      {children}
    </div>
  );
}

interface SideBySideDiffPanelProps {
  tab: FileEditorTab;
  threadId: string | null;
  onChange: (value: string) => void;
  onSave: () => void;
}

/**
 * 编辑器栏里的对比视图：顶部是基准选择与「并排 / 单栏」切换，下方是 Monaco DiffEditor。
 *
 * 用户选并排、但对比区宽度不足时临时退回单栏（不改写偏好）。按 hunk 的保留 / 撤销只在
 * 基准为「本对话改动前」且文件已保存时出现，与单栏行号槽同一口径、同一套 `hunkActions`。
 */
export function SideBySideDiffPanel({ tab, threadId, onChange, onSave }: SideBySideDiffPanelProps) {
  const { t } = useTranslation("editor");
  const entry = useDiffViewEntry(tab.path);
  const setBase = useDiffViewStore((s) => s.setBase);
  const close = useDiffViewStore((s) => s.close);
  const [layoutPref, setLayoutPref] = useDiffLayoutPref();
  const [bodyRef, width] = useElementWidth<HTMLDivElement>();
  const layout = effectiveDiffLayout(layoutPref, width);
  const { state, base, change, replaceBaseline } = useDiffBaseline(
    tab.path,
    threadId,
    entry?.base ?? null,
  );
  const baseline = state.status === "ready" ? state.baseline : null;
  const showHunks = !!baseline?.actionable && !tab.dirty && !tab.readOnly;

  const ctxRef = useRef<DiffHunkContext | null>(null);
  ctxRef.current = {
    threadId,
    path: tab.path,
    change,
    baseline: baseline?.original ?? null,
    actionable: showHunks,
    current: tab.content,
  };
  const pathRef = useRef(tab.path);
  pathRef.current = tab.path;
  const hunkCallbacks = useMemo(
    () =>
      createDiffHunkHandlers(
        () => ctxRef.current as DiffHunkContext,
        (path, next) => {
          // 保存期间切到了别的文件：新基线属于旧文件，不能写进当前视图。
          if (path === pathRef.current) replaceBaseline(next);
        },
      ),
    [replaceBaseline],
  );

  return (
    <div className={`flex h-full min-h-0 flex-col ${SIDE_BY_SIDE_DIFF_ROOT_CLASS}`}>
      <DiffPanelHeader
        base={base}
        canUseThreadBase={!!change}
        onBaseChange={(next) => setBase(tab.path, next)}
        layoutPref={layoutPref}
        narrowFallback={layout !== layoutPref}
        onLayoutChange={setLayoutPref}
        onClose={() => close(tab.path)}
      />
      <div ref={bodyRef} className="min-h-0 flex-1">
        {state.status === "loading" ? (
          <CenteredState>
            <RingSpinner />
            {t("diff.loading")}
          </CenteredState>
        ) : !baseline ? (
          <CenteredState>{t("diff.noBaseline")}</CenteredState>
        ) : (
          <Suspense
            fallback={
              <CenteredState>
                <RingSpinner />
              </CenteredState>
            }
          >
            <SideBySideDiffView
              path={tab.path}
              value={tab.content}
              original={baseline.original}
              layout={layout}
              readOnly={tab.readOnly}
              showHunks={showHunks}
              hunkCallbacks={hunkCallbacks}
              onChange={onChange}
              onSave={onSave}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
