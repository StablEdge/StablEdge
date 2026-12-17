ACTION_INSPECT = "inspect"
ACTION_APPLY = "apply_changes"
ACTION_CREATE = "create_blank"
OFFICE_DOCX_TOOL_NAME = "office_docx"

ROUTE_DOCX_INSPECT = "/secure/office/docx/inspect"
ROUTE_DOCX_SAVE = "/secure/office/docx/save"
ROUTE_DOCX_CREATE = "/secure/office/docx/create"
#: 高风险 op 弹卡前向宿主登记一次性审批票据（宿主 `routes::office_docx_approval::ROUTE_DOCX_APPROVAL`）。
ROUTE_DOCX_APPROVAL = "/secure/office/docx/approval"

#: Agent 写修订 / 批注时的作者名。三处必须一致（`test_docx_review_parity.py` 断言）：
#: 宿主 `src-tauri/src/office_worker/docx_review_ops.rs::DOCX_AGENT_REVISION_AUTHOR`、
#: worker `office-worker/docx-constants.mjs::AGENT_REVISION_AUTHOR`。
DOCX_AGENT_REVISION_AUTHOR = "StablEdge Agent"

#: Agent 改段落文字时是否默认写成修订（tracked）。保持 False：与第 3 期之前的行为一致，
#: 「直接改」仍是默认；用户要求以修订方式改、或文档本身已有修订时，由模型显式带 tracked。
DOCX_AGENT_TRACKED_BY_DEFAULT = False

# ChangeSet op 的 kind（与宿主 `OfficeOp` 的标签同值）。
OP_REPLACE_PARAGRAPH_TEXT = "docx_replace_paragraph_text"
OP_ACCEPT_REVISION = "docx_accept_revision"
OP_REJECT_REVISION = "docx_reject_revision"
OP_ACCEPT_ALL_REVISIONS = "docx_accept_all_revisions"
OP_REJECT_ALL_REVISIONS = "docx_reject_all_revisions"
OP_ADD_COMMENT = "docx_add_comment"
OP_REPLY_COMMENT = "docx_reply_comment"
OP_UPDATE_COMMENT = "docx_update_comment"
OP_SET_COMMENT_DONE = "docx_set_comment_done"
OP_DELETE_COMMENT = "docx_delete_comment"

#: 每次都要用户单独批准的 op。唯一真相源是宿主
#: `src-tauri/src/security/server/routes/office_agent_policy.rs::AGENT_APPROVAL_REQUIRED_DOCX_OPS`，
#: 这里只是镜像（sidecar 据此决定弹卡），两边一致由 `test_docx_review_parity.py` 断言。
DOCX_APPROVAL_REQUIRED_OPS: frozenset[str] = frozenset(
    {OP_ACCEPT_ALL_REVISIONS, OP_REJECT_ALL_REVISIONS, OP_DELETE_COMMENT}
)

#: 审批卡标题里各高风险 op 的名字（与 special_approval 的卡片标题同一做法：sidecar 给定，不由模型给）。
DOCX_APPROVAL_OP_LABELS: dict[str, str] = {
    OP_ACCEPT_ALL_REVISIONS: "接受全部修订",
    OP_REJECT_ALL_REVISIONS: "拒绝全部修订",
    OP_DELETE_COMMENT: "删除批注",
}
DOCX_APPROVAL_TITLE_PREFIX = "Word："
DOCX_APPROVAL_TITLE_SEPARATOR = "、"

#: 修订定位字段（inspect 的 revisions[] 同名项，camelCase → snake_case）；至少给一个。
DOCX_REVISION_POSITION_FIELDS: tuple[str, ...] = ("block_id", "paragraph_id", "row_id", "cell_id", "section_index")
#: inspect `revisions[].kind` 的取值（宿主 `DocxRevisionKind`，camelCase 原样作为 revision_kind 的值）。
DOCX_REVISION_KINDS: frozenset[str] = frozenset(
    {
        "ins",
        "del",
        "moveFrom",
        "moveTo",
        "markIns",
        "markDel",
        "markMoveFrom",
        "markMoveTo",
        "runFormat",
        "markFormat",
        "paragraphFormat",
        "tableFormat",
        "rowIns",
        "rowDel",
        "rowFormat",
        "cellIns",
        "cellDel",
        "cellMerge",
        "cellFormat",
        "sectionFormat",
    }
)

#: 校验失败时的错误码前缀（与 worker / 宿主 `OFFICE_OP_INVALID` 同码）。
OFFICE_OP_INVALID = "OFFICE_OP_INVALID"
OFFICE_OP_REQUIRES_APPROVAL = "OFFICE_OP_REQUIRES_APPROVAL"

# inspect 给模型的批注 / 修订摘要上限：大文档的修订可能上千条，全量会挤爆上下文。
DOCX_INSPECT_MAX_REVISIONS = 60
DOCX_INSPECT_MAX_COMMENTS = 40
#: 单条修订 / 批注正文给模型的最大字符数。
DOCX_INSPECT_REVISION_TEXT_CHARS = 80
DOCX_INSPECT_COMMENT_TEXT_CHARS = 200
#: blocks 里 run / 段落 / 行 / 单元格上的修订细节字段：revisions[] 已带定位与文字，不再逐处给模型。
#: 段落的 markRevision 很短且能直接看出段落标记修订，保留。
DOCX_BLOCK_REVIEW_FIELDS: frozenset[str] = frozenset(
    {"revision", "parentRevision", "deletedText", "commentIds", "formatChange", "markFormatChange"}
)
#: blocks 里只给编辑器用的字段：段落的 w14:paraId 只用来在前端发稳定 key，智能体只认位置 id（p<n>），不给模型。
DOCX_BLOCK_EDITOR_ONLY_FIELDS: frozenset[str] = frozenset({"paraId"})
#: revisions[] 每项给模型的字段（其余如 formatChange 明细折成 formatProps）。
DOCX_REVISION_SUMMARY_FIELDS: tuple[str, ...] = (
    "key",
    "kind",
    "id",
    "author",
    "date",
    "blockId",
    "paragraphId",
    "rowId",
    "cellId",
    "sectionIndex",
    "runIds",
    "moveName",
)
#: read_content 文本摘要里列出的修订作者 / 未解决批注条数上限。
DOCX_READ_MAX_AUTHORS = 8
DOCX_READ_MAX_OPEN_COMMENTS = 10
