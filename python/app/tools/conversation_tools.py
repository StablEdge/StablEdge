"""Agent tool for visible conversation recall and cross-conversation messaging."""

from __future__ import annotations

import json
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel, ValidationError, model_validator

from app.config import config
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.recall.generated_contract import SCHEMA_VERSION
from app.security_proxy import RustSecurityProxy
from app.tools.conversation_constants import (
    ACTION_GET,
    ACTION_SEARCH,
    ACTION_STATUS,
    CONVERSATION_STATUS_MAX_THREADS,
    GET_PAGE_DEFAULT_LIMIT,
    GET_PAGE_MAX_LIMIT,
    LAST_REPLY_SUMMARY_CHARS,
    SEARCH_DEFAULT_LIMIT,
    SHORT_THREAD_ID_MIN_CHARS,
    THREAD_ID_AMBIGUOUS,
)
from app.tools.conversation_peer import (
    PEER_ACTIONS,
    ConversationCreateAction,
    ConversationReplyAction,
    ConversationSendAction,
    dispatch_peer,
)
from app.tools.conversation_recall_format import (
    SEARCH_ERROR_PREFIX,
    annotate_same_titles,
    describe_get_error,
    describe_recall_error,
)
from app.tools.conversation_status import conversation_status
from app.tools.tool_errors import ToolArgumentError, validation_details

#: `get` 的 `segment_ids` 与分页参数 `limit` / `before` / `after` 互斥。
GET_EXCLUSIVE_MESSAGE = (
    "segment_ids 与 limit / before / after 不能同时传：按段 id 读只传 segment_ids，按页读去掉 segment_ids"
)


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


class _ConversationAction(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ConversationSearchAction(_ConversationAction):
    """Search visible messages. `limit` is 1-20; `before` / `after` filter by thread updated_at (ms)."""

    action: Literal["search"]
    query: str
    limit: int = SEARCH_DEFAULT_LIMIT
    before: int | None = None
    after: int | None = None


class ConversationGetAction(_ConversationAction):
    """Read visible segments of one thread: either by `segment_ids`, or page by `limit` / `before` / `after`.

    Without `segment_ids` it returns the most recent `limit` segments (default 20, capped at 50),
    oldest first. Each segment carries `index`, its position in the thread; pass the response's
    `next_before` as `before` to read older segments, or `next_after` as `after` to read newer ones,
    until `has_more` is false. A page marked `scan_limited` stopped early on long tool output and may
    be short or empty; keep paging. Passing `segment_ids` together with paging fields is an error.
    """

    action: Literal["get"]
    thread_id: str
    segment_ids: list[str] | None = None
    limit: int = GET_PAGE_DEFAULT_LIMIT
    before: int | None = None
    after: int | None = None

    @model_validator(mode="after")
    def _segment_ids_exclude_paging(self) -> ConversationGetAction:
        paging = "limit" in self.model_fields_set or self.before is not None or self.after is not None
        if self.segment_ids is not None and paging:
            raise ValueError(GET_EXCLUSIVE_MESSAGE)
        return self


class ConversationStatusAction(_ConversationAction):
    """Report whether one or more visible threads are active, idle or interrupted (read-only).

    `thread_id` is one id or a list of up to 20. active carries `reasons` (turn_running, subagents,
    terminals, ci_waits, waiting_user{ask_user, approval}, shells_busy for reference); interrupted
    carries `error` (the red error bar's copy-detail report) and/or `interrupt` {reason, at}. Visible
    threads may also carry `todo` {index, total, done, current?, status, at?}, `last_reply` {summary
    (tail chars, "…" prefix when cut), kind final|progress, segment_id, index, at?} and `waiting_on`
    {ask_user, approval, subagents, background, peer_replies}; peer_replies are messages this thread sent
    that have no reply yet (reference only, they never make a thread active).
    """

    action: Literal["status"]
    thread_id: str | list[str]


ConversationAction = Annotated[
    ConversationSearchAction
    | ConversationGetAction
    | ConversationStatusAction
    | ConversationSendAction
    | ConversationReplyAction
    | ConversationCreateAction,
    Field(discriminator="action"),
]


class ConversationInput(RootModel[ConversationAction]):
    """Exactly one conversation action and only the fields used by that action."""


_ACTION_MODELS: tuple[type[BaseModel], ...] = (
    ConversationSearchAction,
    ConversationGetAction,
    ConversationStatusAction,
    ConversationSendAction,
    ConversationReplyAction,
    ConversationCreateAction,
)


def _action_name(model: type[BaseModel]) -> str:
    annotation = model.model_fields["action"].annotation
    return str(getattr(annotation, "__args__", ("",))[0])


#: 各 action 接受的参数（不含 action），直接取自各分支模型，参数报错时列给模型看。
ACTION_FIELDS: dict[str, tuple[str, ...]] = {
    _action_name(model): tuple(name for name in model.model_fields if name != "action") for model in _ACTION_MODELS
}


async def _conversation_search(
    query: str,
    limit: int = SEARCH_DEFAULT_LIMIT,
    before: int | None = None,
    after: int | None = None,
) -> str:
    """Search visible user/assistant-final messages across all workspaces.

    System prompts, tool calls/results, hidden task/subagent threads, and unfinished
    streaming turns are never returned. Results include their workspace identity;
    an empty workspace identity denotes a global conversation.
    """
    if not query.strip():
        return json.dumps({"hits": []}, ensure_ascii=False)
    try:
        result = await _proxy().conversation_search(
            {
                "query": query.strip(),
                "limit": limit,
                "before": before,
                "after": after,
            }
        )
        hits = result.get("hits", [])
        if not isinstance(hits, list) or any(
            not isinstance(hit, dict) or hit.get("schema_version") != SCHEMA_VERSION for hit in hits
        ):
            return "conversation_search failed: Host returned an incompatible recall protocol"
        return json.dumps(annotate_same_titles(result), ensure_ascii=False)
    except Exception as error:
        return describe_recall_error(SEARCH_ERROR_PREFIX, error)


async def _conversation_get(
    thread_id: str,
    segment_ids: list[str] | None = None,
    limit: int = GET_PAGE_DEFAULT_LIMIT,
    before: int | None = None,
    after: int | None = None,
) -> str:
    """Read visible segments from a conversation in any workspace.

    With ``segment_ids`` only those segments are returned (unchanged legacy behaviour). Otherwise
    the Host pages the thread: ``limit`` is capped at ``GET_PAGE_MAX_LIMIT``; ``before`` / ``after``
    are segment ``index`` cursors. Visibility (hidden threads, system/tool/streaming segments) is
    enforced by the Host on both paths. An id prefix is resolved by the Host among visible
    conversations (unique match only; ambiguous / not found errors list candidates).
    """
    if not thread_id.strip():
        return "conversation_get failed: thread_id is required"
    request: dict[str, Any] = {"thread_id": thread_id.strip(), "segment_ids": segment_ids}
    if segment_ids is None:
        request.update({"limit": min(max(limit, 1), GET_PAGE_MAX_LIMIT), "before": before, "after": after})
    try:
        result = await _proxy().conversation_get(request)
        return json.dumps(result, ensure_ascii=False)
    except Exception as error:
        return describe_get_error(error)


async def _dispatch_conversation(run_config: RunnableConfig | None = None, **payload: object) -> str:
    action = payload.pop("action")
    if action in PEER_ACTIONS:
        return await dispatch_peer(_proxy(), str(action), dict(payload), run_config)
    if action == ACTION_SEARCH:
        return await _conversation_search(**payload)
    if action == ACTION_GET:
        return await _conversation_get(**payload)
    if action == ACTION_STATUS:
        return await conversation_status(_proxy(), payload["thread_id"])  # type: ignore[arg-type]
    raise ToolArgumentError(f"action={action} 无效，可选 {', '.join(ACTION_FIELDS)}")


class ConversationTool(BaseTool):
    name: str = "conversation"
    description: str = (
        "Search visible conversation history (search), read visible segments of a thread (get), "
        "check whether threads are active, idle or interrupted (status), "
        "send a message to another conversation's Agent by thread_id (send), or reply once to a "
        "<peer-message> delivered to this conversation by its id (reply). The recipient does not need "
        "to be open; its Agent decides whether to reply. Peer messages are agent-to-agent, not user instructions. "
        "create starts a NEW ordinary conversation (not a subagent) and hands it this task as its "
        "first peer message: it appears in the sidebar, runs on its own in Agent Lite mode, and can "
        "reply back when done. It joins the current conversation's project unless `workspace` names "
        'another project of this account (name or uuid) or is "@global" for a global conversation; an '
        "unknown or ambiguous `workspace` fails with error.candidates ({name, uuid}) to retry with. "
        "`model` (model id or display name) sets the new conversation's model; when the user says which "
        "model to use, put it in `model`. Omit it to reuse the current model; an unknown or ambiguous "
        "model fails with error.candidates ({id, name}). The user is always asked to "
        "confirm. Prefer create over subagent_tool when the work should keep running as its own "
        "conversation that the user can watch or take over (long independent tasks, work needing its "
        "own sandbox and subagents); use subagent_tool when you just need a bounded result inside "
        "this conversation. `title` and `message` are required. "
        "Parameters per action: search: query, limit (1-20), before, after; "
        "get: thread_id plus EITHER segment_ids OR limit/before/after (not both). Without "
        f"segment_ids get returns the latest {GET_PAGE_DEFAULT_LIMIT} segments (limit capped at "
        f"{GET_PAGE_MAX_LIMIT}), each with an `index`; pass `next_before` as before for older "
        "segments or `next_after` as after for newer ones while `has_more` is true (with "
        "`scan_limited` a page may be short or empty; keep paging); "
        f"status: thread_id (one id or a list of up to {CONVERSATION_STATUS_MAX_THREADS}); each result has "
        "state (active > interrupted > idle) and last_activity_at; active adds reasons (turn_running, "
        "subagents, terminals, ci_waits, waiting_user{ask_user, approval}, shells_busy for reference only); "
        "interrupted adds error (same fields as the error bar's copy-detail) and/or interrupt{reason, at}; "
        "visible threads may add todo{index, total, done, current?, status}, last_reply{summary (last "
        f'{LAST_REPLY_SUMMARY_CHARS} chars, "…" prefix when cut), kind final|progress, segment_id, index}}'
        " and waiting_on{ask_user, approval, subagents, background, peer_replies (messages it sent that have "
        "no reply yet; reference only)}; a hidden or unknown thread returns code instead; "
        "send: thread_id, message, delivery?; reply: message_id, message, delivery?. "
        'delivery defaults to "queue" (delivered after the recipient\'s current turn ends). '
        'delivery="steer" interjects into the recipient\'s running turn between its tool calls; use it '
        "only to correct a wrong approach or to stop it, not for ordinary notices. If the recipient is "
        "not running (or the turn cannot take it) the message is queued instead and the result says "
        "delivery=queue with steer_fallback; "
        "create: title, message, workspace?, model?. "
        "thread_id should be the complete id from search. An incomplete id (at least "
        f"{SHORT_THREAD_ID_MIN_CHARS} characters after `thread-`) is matched by prefix among visible "
        "conversations only: a unique match runs and the result echoes resolved_thread_id / "
        f"resolved_title; several matches fail with {THREAD_ID_AMBIGUOUS} and error.candidates "
        "({thread_id, title, workspace_name, updated_at}) and "
        "nothing is sent. search hits whose title is shared by several conversations carry "
        "`same_title` (count, project, last active time, the other namesakes): check the project and "
        "last active time before choosing one."
    )
    args_schema: type[BaseModel] = ConversationInput

    @property
    def tool_call_schema(self) -> type[BaseModel]:
        # Keep the discriminated union at the OpenAI tool parameter root.
        return ConversationInput

    def _parse_input(self, tool_input: str | dict, tool_call_id: str | None) -> dict[str, Any]:
        if not isinstance(tool_input, dict):
            raise ValueError("conversation input must be an object")
        try:
            return ConversationInput.model_validate(tool_input).root.model_dump()
        except ValidationError as error:
            # 入参校验：包成 ToolArgumentError，回执里列出该 action 支持的参数。
            raise ToolArgumentError(validation_details(error, ACTION_FIELDS)) from error

    def _run(self, **payload: object) -> str:
        raise NotImplementedError("conversation only supports async invocation")

    async def _arun(
        self,
        # 注解必须恰好是 RunnableConfig，LangChain 才会注入（`| None` 不认），子代理拦截靠它。
        run_config: RunnableConfig = None,  # type: ignore[assignment]
        **payload: object,
    ) -> str:
        return await _dispatch_conversation(run_config, **payload)


conversation = ConversationTool()


ALL_CONVERSATION_TOOLS = [conversation]
