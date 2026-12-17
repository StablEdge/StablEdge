import { useTranslation } from "react-i18next";
import { ChatMarkdown } from "../../components/Chat/ChatMarkdown";
import { DriveApprovalDetails } from "./DriveApprovalDetails";
import type {
  KnowledgeApprovalPayload,
  KnowledgeDiffHunk,
  KnowledgeUpdateApproval,
} from "./knowledgeApprovalPayload";

const SIDE_CLASS = "min-w-0 overflow-auto rounded-md border px-3 py-2 max-h-64";
const BEFORE_CLASS = `${SIDE_CLASS} border-danger-border bg-danger-soft`;
const AFTER_CLASS = `${SIDE_CLASS} border-success-border bg-success-soft`;

function DiffSide({
  label,
  content,
  truncated,
  className,
}: {
  label: string;
  content: string;
  truncated: boolean;
  className: string;
}) {
  const { t } = useTranslation("chat");
  return (
    <div className="grid min-w-0 gap-1">
      <div className="text-micro text-fg-muted">{label}</div>
      <div className={className}>
        {content ? (
          <ChatMarkdown content={content} />
        ) : (
          <span className="text-caption text-fg-subtle">{t("knowledgeTool.diff.empty")}</span>
        )}
        {truncated && (
          <div className="mt-1 text-micro text-fg-subtle">{t("knowledgeTool.diff.truncated")}</div>
        )}
      </div>
    </div>
  );
}

function HunkView({ hunk }: { hunk: KnowledgeDiffHunk }) {
  const { t } = useTranslation("chat");
  return (
    <div className="grid gap-2 sm:grid-cols-2" data-testid="knowledge-diff-hunk">
      <DiffSide
        label={t("knowledgeTool.diff.before")}
        content={hunk.before}
        truncated={hunk.beforeTruncated}
        className={BEFORE_CLASS}
      />
      <DiffSide
        label={t("knowledgeTool.diff.after")}
        content={hunk.after}
        truncated={hunk.afterTruncated}
        className={AFTER_CLASS}
      />
    </div>
  );
}

function UpdateDetails({ payload }: { payload: KnowledgeUpdateApproval }) {
  const { t } = useTranslation("chat");
  return (
    <>
      <div>
        {t("knowledgeTool.document")}: <span className="text-fg-secondary">{payload.name}</span>
      </div>
      <div>
        {t("knowledgeTool.chars", { before: payload.beforeChars, after: payload.afterChars })}
      </div>
      {payload.hunks.length === 0 ? (
        <div>{t("knowledgeTool.diff.unchanged")}</div>
      ) : (
        payload.hunks.map((hunk, index) => <HunkView key={index} hunk={hunk} />)
      )}
      {payload.omittedHunks > 0 && (
        <div>{t("knowledgeTool.diff.omitted", { hunks: payload.omittedHunks })}</div>
      )}
    </>
  );
}

/** 知识库写入确认卡正文：update 展示渲染后的修改前后对比，rename 展示旧名 → 新名，drive_* 见 DriveApprovalDetails。 */
export function KnowledgeApprovalDiff({ payload }: { payload: KnowledgeApprovalPayload }) {
  const { t } = useTranslation("chat");
  return (
    <div
      className="grid gap-2 px-4 py-2 text-caption text-fg-subtle"
      data-testid="knowledge-approval-details"
    >
      {payload.action !== "rename" && payload.action !== "update" ? (
        <DriveApprovalDetails payload={payload} />
      ) : payload.action === "rename" ? (
        <div>
          {t("knowledgeTool.rename")}: <span className="text-fg-secondary">{payload.oldName}</span>
          {" → "}
          <span className="text-fg-secondary">{payload.newName}</span>
        </div>
      ) : (
        <UpdateDetails payload={payload} />
      )}
    </div>
  );
}
