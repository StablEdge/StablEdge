"""统一 office 工具描述里的 docx 段落（模型唯一能看到的 docx op 用法说明）。

单独成文件：描述随第 5 期的批注 / 修订 op 变长，放在 ``office_tool`` 里会把那份运行时文件撑大；
作者名、摘要上限都从常量拼进来，改常量时描述自动跟上。
"""

from __future__ import annotations

from app.office_docx.constants import (
    DOCX_AGENT_REVISION_AUTHOR,
    DOCX_INSPECT_MAX_COMMENTS,
    DOCX_INSPECT_MAX_REVISIONS,
)

DOCX_OPS_DESCRIPTION = (
    "\ndocx ops (ids come from inspect_layout; if any op fails, nothing in the batch is written):"
    "\n- docx_replace_paragraph_text{paragraph_id,text,tracked?}: paragraph_id is blocks[].id (e.g. p3); "
    "text is the whole new paragraph text; in-paragraph formatting is kept. tracked:{} writes the edit as tracked "
    f'changes (w:ins/w:del) by "{DOCX_AGENT_REVISION_AUTHOR}". Pass tracked:{{}} when the user asks to edit '
    "with track changes, or when the document already has revisions (reviewSummary.revisions.total > 0); "
    "otherwise omit it (default: direct edit)."
    "\n- docx_accept_revision / docx_reject_revision{key,revision_kind,author,date,<position>}: copy one item of "
    "revisions[]: key; kind -> revision_kind (value unchanged, e.g. ins, del, markIns, rowDel); author; date "
    "(required, keep null if null); position fields renamed camelCase -> snake_case, at least one: "
    "blockId->block_id, paragraphId->paragraph_id, rowId->row_id, cellId->cell_id, sectionIndex->section_index; "
    "optional id, runIds->run_ids, moveName->move_name. OFFICE_REVISION_MISMATCH means the document changed: "
    "inspect again."
    "\n- docx_accept_all_revisions / docx_reject_all_revisions{authors?}: every revision, or only these authors'."
    "\n- docx_add_comment{paragraph_id,start?,end?,text}: comment on [start,end) of that paragraph's text; "
    "offsets are UTF-16 code units, the same unit as comments[].anchor offsets (an emoji counts 2); omit both "
    "for the whole paragraph. The new comment's id is only known after inspecting again."
    "\n- docx_reply_comment{parent_id,text}, docx_update_comment{comment_id,text}, "
    "docx_set_comment_done{comment_id,done}, docx_delete_comment{comment_id}; ids are comments[].id."
    "\nFor tracked edits, new comments and replies, author, date and initials are set by the tool "
    f'(always "{DOCX_AGENT_REVISION_AUTHOR}"); values you pass are ignored. Accept / reject ops still copy '
    "the target revision's own author and date."
    "\nApproval: a batch containing docx_accept_all_revisions, docx_reject_all_revisions or docx_delete_comment "
    "asks the user to approve that exact batch every time (the whole batch waits, so keep other ops separate). "
    "If the user rejects it or the card times out, nothing is written and the result starts with "
    "OFFICE_OP_REQUIRES_APPROVAL; do not work around it."
    f"\ninspect_layout on docx lists at most {DOCX_INSPECT_MAX_REVISIONS} revisions and "
    f"{DOCX_INSPECT_MAX_COMMENTS} comments (document order, long text clipped) plus reviewSummary counts; "
    "reviewSummary.truncated=true means more exist. Per-run revision details are omitted."
    "\nEdit protection: inspect_layout has protection:{edit} only when the document enforces Word's "
    '"restrict editing". edit=readOnly or forms: do not write any docx op; comments: only comment ops '
    "(add / reply / update / done / delete); trackedChanges: comment ops are allowed, text edits must pass "
    "tracked:{} and do not accept or reject revisions. Any other edit value counts as readOnly. The user's "
    "editor shows the document read-only accordingly. A batch with any op the protection forbids fails with "
    "OFFICE_DOC_PROTECTED and nothing is written. Tell the user the document is protected; if they want it "
    'changed anyway, suggest the editor toolbar button "复制一份来改" / "Make a copy to edit" (it '
    "creates an unprotected copy next to the original and opens it), and only after they agree and the copy "
    "exists, edit the copy. Never try to remove the protection yourself. Do not copy a protected document "
    "with file or shell copy tools either: such a copy is still protected."
)
