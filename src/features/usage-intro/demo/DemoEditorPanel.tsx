import { Code as CodeIcon, Eye } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { EditorPaneSkeleton } from "../skeletons/EditorPaneSkeleton";
import type { IntroDemoPhase } from "../useIntroDemoPhase";
import { WorkspaceTabBar } from "../../../shared/ui/WorkspaceTabBar";
import { FileIcon } from "../../../components/fileIcons/FileIcon";
import { MarkdownPreview } from "../../../components/editor/previews/MarkdownPreview";
import { formatNumber, getLocale } from "../../../i18n";

const DEMO_TAB_ID = "demo-welcome";
const DEMO_FILE_PATH = "my-project/welcome.md";

function DemoEditorStatusBar({ welcomeMd }: { welcomeMd: string }) {
  const { t } = useTranslation("editor");
  const locale = getLocale();
  const lineCount = welcomeMd ? welcomeMd.split(/\r\n|\r|\n/).length : 0;
  const charCount = welcomeMd.length;

  return (
    <div className="shrink-0 flex h-7 items-center gap-3 border-t border-line px-2 text-caption text-fg-muted">
      <span className="truncate">
        {lineCount} {t("status.lines")}
      </span>
      <span className="truncate">
        {formatNumber(charCount, locale)} {t("status.chars")}
      </span>
    </div>
  );
}

/** 导览 Demo 编辑器面板：视觉对齐 `EditorPane`（预览模式）。 */
export function DemoEditorPanel({ phase }: { phase: IntroDemoPhase }) {
  const { t: tIntro } = useTranslation("usage-intro");
  const { t } = useTranslation("editor");
  const editorTab = tIntro("demo.editorTab");
  const welcomeMd = tIntro("demo.welcomeMd");

  return (
    <div
      data-demo
      className="pointer-events-none relative flex h-full min-h-0 w-full min-w-0 select-none flex-col overflow-hidden rounded-lg border border-line bg-surface text-fg"
    >
      <WorkspaceTabBar
        tabs={[
          {
            id: DEMO_TAB_ID,
            title: editorTab,
            active: true,
            icon: <FileIcon fileName={editorTab} />,
          },
        ]}
        onSelect={() => {}}
        onClose={() => {}}
        closeTitle={t("file.closeTab")}
      />

      <div className="flex items-center gap-1 border-b border-line px-2 py-1">
        <span className="min-w-0 flex-1 truncate text-body text-fg-muted" title={DEMO_FILE_PATH}>
          {DEMO_FILE_PATH}
        </span>
        <div className="flex items-center gap-1 rounded px-1.5 py-0.5 text-body text-fg-muted">
          <CodeIcon size={13} />
          {t("file.code")}
        </div>
        <div className="flex items-center gap-1 rounded px-1.5 py-0.5 text-body text-fg-secondary">
          <Eye size={13} />
          {t("file.preview")}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {phase === "skeleton" ? <EditorPaneSkeleton /> : <MarkdownPreview content={welcomeMd} />}
      </div>

      {phase === "filled" ? <DemoEditorStatusBar welcomeMd={welcomeMd} /> : null}
    </div>
  );
}
