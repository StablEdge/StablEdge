"""Sidecar agent 路由中的消息构造与图像处理纯函数族。

把 `agent_routes.py` 中所有"前端 history → LangChain messages"相关的纯
函数迁出，便于单元测试与复用。本模块**不**触达 FastAPI 路由层，也不依赖
SSE / 取消状态，`stream_routes` 可以直接 import。

**LangChain 行为不变约束**：

- `_build_messages` 输出的最后一条永远是当前 turn 的 `HumanMessage`（无条件
  追加）。早期版本曾尝试在"history 末是 HumanMessage 且 content 等于 current"
  时跳过追加，但实际不可达：`current` 经过 `decorate_request_with_plan` 已带
  plan 前缀；带图片时 `human_msg.content` 是 `list[dict]`，与 `current` 字符
  串永远 not-equal。错误命中反而会让"重发同图同文"漏掉图片。
- `_ensure_tool_message_pairing` 是发送前配对校验的唯一收口点：保证每个带
  `tool_calls` 的 `AIMessage` 之后立即跟随对应 `tool_call_id` 的
  `ToolMessage`（缺失项补"[结果缺失]"），并整条删除孤儿 `tool_result`、空
  `tool_call_id` 与重复 ID（判据与修复都在 `agent.context.tool_turns`）。
- 图片预算：单图 base64 ≤ `IMAGE_MAX_B64_BYTES`（5MB），单条消息
  ≤ `TOTAL_IMAGE_BUDGET`（15MB），超额的图片原位占位跳过（见 `image_budget`）。

**图像处理已迁出**：压缩 / base64 缓存 / 对照组落库全部收敛到
`image_payload_store.py`（避免本模块继续膨胀）。本模块只负责把
`resolve_image_data_url` 产出的 data URL 拼进 `HumanMessage` 的
`image_url` content block。
"""

from __future__ import annotations

import logging
from functools import partial

from app.agent.context.background_compact_constants import (
    HARNESS_SUMMARY_HISTORY_PREFIX,
    SEGMENT_MESSAGE_ID_PREFIX,
    UNANCHORED_MESSAGE_KEY,
)
from app.agent.context.tool_budget import replayed_tool_text
from app.agent.context.tool_turns import pairing_log_fields, repair_pairing, validate_pairing
from app.agent.model_slots import SLOT_AGENT
from app.agent.prompts.definition import split_for_images, tool_result_content
from app.agent.prompts.remote_surface import REMOTE_SURFACE_CONTEXT
from app.agent.services.mode_policy import MODE_AGENT, REQUEST_MODES, is_remote_surface
from app.agent.services.nul_text import strip_nul
from app.agent.team_hooks import ColleagueReq, ShareRefs, prepend_share_context
from app.config import model_assignments
from app.llm.model_key import require_concrete_model_key
from app.llm.proxy.tool_call import reshape_history_calls
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

from .contracts import CodeReferenceItem, HistoryItem, ImageAttachment, MessageRequest
from .html_annotation_expand import expand_html_annotations
from .image_budget import (  # noqa: F401 - 422 异常与错误码由本模块转导出
    IMAGE_RECOVERY_ERROR_CODE,
    DeferredImageMessages,
    ImageAttachmentRecoveryRequired,
    allocate_request_images,
    message_image_blocks,
)
from .plan_revise import confirmed_plan

logger = logging.getLogger(__name__)
_HUMAN_TYPES = ("human", "user")


def _build_model_config(model_key: str, override: dict | None) -> dict[str, str]:
    """Merge role assignments and require every configured model to be concrete."""
    mc = model_assignments.get_snapshot()
    mc[SLOT_AGENT] = require_concrete_model_key(model_key)
    if override:
        mc.update(override)
    for slot, value in list(mc.items()):
        if value is None or (isinstance(value, str) and not value.strip()):
            if slot == SLOT_AGENT:
                raise ValueError("agent model slot must be a concrete model key")
            mc.pop(slot)
            continue
        mc[slot] = require_concrete_model_key(value)
    return mc


def _dropped_images_notice(count: int, model_key: str) -> str:
    """丢图告知块：拼到用户输入前，让模型在回复里如实转达。

    没有走 SSE 单独发一帧「警告」事件，是因为那要新增 wire 事件类型 + 前端 handler
    + 13 个 locale 文案；而丢图是**必须让用户知道**的信息（否则用户会以为模型看过
    图并据此回答，拿到的却是纯文本臆测）。注入用户 turn 是零契约成本且对所有模型
    都生效的做法。
    """
    return (
        f"[System notice] The user attached {count} image(s) this time, but the current model `{model_key}` does not support image input, "
        "so the images did **not** reach you. Do not guess their content. First tell the user truthfully that the images were ignored, "
        "and suggest switching to a vision-capable model, or having you read the local image files with the analyze_image / analyze_images tools."
    )


async def resolve_model_vision_support(model_key: str) -> tuple[bool, dict]:
    """返回本轮图片发送判定和原始档案，过期档案的否定值不再拦截。
    用户附件、工具选择、file/browser 规则和截图自动注入共用本轮判定，避免重复查询。
    仅显式布尔 false 禁图，缺档、畸形或查询失败均尝试发送。
    """
    from .deps import _get_engine

    try:
        engine = _get_engine()
        profile = await engine.get_model_profile(model_key)
        stale = hasattr(engine, "is_profile_stale") and engine.is_profile_stale(model_key) is True
    except Exception:
        logger.warning("Vision capability lookup failed; allowing images for %s", model_key)
        return True, {}
    profile = profile if isinstance(profile, dict) else {}
    return stale or profile.get("supports_multimodal") is not False, profile


async def _resolve_image_support(
    req: MessageRequest,
    model_key: str,
    *,
    vision: tuple[bool, dict] | None = None,
) -> tuple[list[ImageAttachment] | None, str]:
    """判定当前模型能否收图。

    返回 `(images, notice)`：`images` 为 None 表示丢图；`notice` 非空时由调用方拼到
    用户输入前（见 `_dropped_images_notice`）。**丢图不再静默**——此前只写 warning
    日志，用户侧完全无感，会把模型的纯文本臆测当成"看图后的回答"。

    `vision` 复用本轮的判定和档案，不二次查询。
    """
    if not req.image_attachments:
        return req.image_attachments, ""
    supports_multimodal, _ = vision if vision is not None else await resolve_model_vision_support(model_key)
    if supports_multimodal:
        return req.image_attachments, ""
    logger.warning(
        "Dropping %d image attachment(s): model '%s' supports_multimodal=false",
        len(req.image_attachments),
        model_key,
    )
    return None, _dropped_images_notice(len(req.image_attachments), model_key)


def _ensure_tool_message_pairing(msgs: list, *, thread_id: str = "", model_key: str = "") -> list:
    """双向配对校验：既补"调用缺结果"，也删除"结果缺调用"的孤儿。

    这是"前端 history → 上游 messages"的唯一收口点，也是整改要求 §三 P0-2
    的发送前校验落点。旧实现只补一个方向（缺失结果填 ``[结果缺失]``），孤儿
    ``tool_result`` / 空 ``tool_call_id`` / 重复 ID 会原样穿过去被上游 400 拒
    收。修复策略与判据都在 ``context.tool_turns``（单点真源），这里只负责在
    真的发生过修复时打一条结构化日志（P1 可观测性）。
    """
    repaired, report = repair_pairing(msgs)
    if not report.ok:
        logger.warning(
            "Repaired tool pairing before upstream request | thread=%s model=%s %s",
            thread_id,
            model_key,
            pairing_log_fields(report),
        )
    return repaired


def _build_messages(
    history: list[HistoryItem] | None,
    current: str,
    image_attachments: list[ImageAttachment] | None = None,
    *,
    thread_id: str = "",
    stream_id: str = "",
    model_key: str = "",
    append_current: bool = True,
    surface: str = "",
    supports_vision: bool = False,
):
    """装配上游 messages，并落一条结构化装配日志（整改要求 §三 P1 可观测性）。

    日志字段（thread / model / 条数 / 首条 role 与 content block 类型 / 配对
    校验结果 / 脱敏孤儿 ID）就是联调时对齐同一 trace 所需的最小集合，因此**每
    次请求**都记一行，而不是只在出问题时记。
    """
    msgs = _assemble_messages(
        history,
        current,
        image_attachments,
        thread_id=thread_id,
        stream_id=stream_id,
        model_key=model_key,
        append_current=append_current,
        surface=surface,
        supports_vision=supports_vision,
    )
    logger.info(
        "Assembled upstream messages | thread=%s model=%s %s",
        thread_id,
        model_key,
        pairing_log_fields(validate_pairing(msgs)),
    )
    return msgs


def _assemble_messages(
    history: list[HistoryItem] | None,
    current: str,
    image_attachments: list[ImageAttachment] | None = None,
    *,
    thread_id: str = "",
    stream_id: str = "",
    model_key: str = "",
    append_current: bool = True,
    surface: str = "",
    supports_vision: bool = False,
):
    """Convert frontend history + current message into LangChain messages.

    `thread_id` / `stream_id` / `model_key` 仅用于图片 payload 的缓存目录与
    对照组落库（见 `image_payload_store`），不影响 LangChain 消息形状。

    `surface` 为远端时在最前面插一条场景说明（见
    `agent.prompts.remote_surface`）。它必须**每轮都插、逐字一致、位置不变**——这条消息处在
    prompt cache 命中前缀的最前段，内容或位置一抖动，整条前缀就作废。
    """
    msgs = []
    if is_remote_surface(surface):
        msgs.append(HumanMessage(content=REMOTE_SURFACE_CONTEXT))
    anchor_ids: set[str] = set()
    ctx = {"thread_id": thread_id, "stream_id": stream_id, "model_key": model_key}
    # 带图的历史 human 与工具截图回放先留占位，序列定下来后与当前轮共用一个总额分配（见 image_budget）。
    deferred = DeferredImageMessages()
    if history:
        for item in history:
            item_type = item.type or item.role
            before = len(msgs)
            if item_type in _HUMAN_TYPES:
                # 换到纯文本模型后只回放正文；不要读取旧图，也不要改动切回视觉模型时要用的历史。
                attachments = item.image_attachments if supports_vision else None
                build = partial(_build_human_message, item.content, attachments, historical=True, **ctx)
                msgs.append(deferred.defer_human(build, attachments, ctx))
            elif item_type in ("assistant", "ai"):
                msg = AIMessage(content=item.content, additional_kwargs=_ai_history_kwargs(item))
                if item.tool_calls:
                    msg.tool_calls = reshape_history_calls(item.tool_calls)
                msgs.append(msg)
            elif item_type == "tool":
                msgs.append(
                    ToolMessage(
                        # 要原样透传的 Skill 结果（Q279）短于单条上限，重算截断对它是空操作。
                        content=tool_result_content(
                            replayed_tool_text(item.content, item.model_content), item.definition_reminder
                        ),
                        tool_call_id=item.tool_call_id or "",
                    )
                )
            if len(msgs) > before:
                _set_anchor_id(msgs[-1], item.anchor_seq, anchor_ids)

    msgs = _ensure_tool_message_pairing(msgs, thread_id=thread_id, model_key=model_key)
    # 附图回放反向依赖 api.agent 的图片存储，放在函数里导入；history 带着当时落库的附图决定。
    from app.agent.services.image_injection_replay import replay_tool_image_injections

    msgs = replay_tool_image_injections(
        msgs,
        supports_vision=supports_vision,
        thread_id=thread_id,
        model_key=model_key,
        history=history,
        deferred=deferred,
    )
    current_blocks, msgs = allocate_request_images(msgs, deferred, image_attachments if append_current else None, **ctx)

    if not append_current:
        return msgs

    # 防御：history 已含与 current 相同的末条 user 时不再重复追加（常见于
    # 前端把本轮 user segment 误编入 history）。
    if (
        not image_attachments
        and msgs
        and isinstance(msgs[-1], HumanMessage)
        and isinstance(msgs[-1].content, str)
        and msgs[-1].content == current
    ):
        return msgs

    msgs.append(
        _build_human_message(
            current,
            image_attachments,
            thread_id=thread_id,
            stream_id=stream_id,
            model_key=model_key,
            historical=False,
            image_blocks=current_blocks,
        )
    )
    return msgs


def _ai_history_kwargs(item: HistoryItem) -> dict:
    """Harness 收尾总结不是主模型的迭代，标为不可锚定：后台压缩不拿它当切点。"""
    kwargs = dict(item.additional_kwargs or {})
    if item.content.startswith(HARNESS_SUMMARY_HISTORY_PREFIX):
        kwargs[UNANCHORED_MESSAGE_KEY] = True
    return kwargs


def _set_anchor_id(message: BaseMessage, anchor_seq: int | None, used: set[str]) -> None:
    """把前端 segment 序号写成消息 id，后台压缩据此把切点映射回前端（非阻断式上下文压缩设计 §5.1）。

    id 不进 wire 与前缀指纹。同一序号只用一次：``add_messages`` 遇到重复 id 会把前一条替换掉。
    """
    if anchor_seq is None:
        return
    anchor = f"{SEGMENT_MESSAGE_ID_PREFIX}{anchor_seq}"
    if anchor not in used:
        used.add(anchor)
        message.id = anchor


def _build_human_message(
    content: str,
    image_attachments: list[ImageAttachment] | None,
    *,
    thread_id: str,
    stream_id: str,
    model_key: str,
    historical: bool,
    image_blocks: list[dict] | None = None,
) -> HumanMessage:
    """用同一逻辑构造当前轮和历史轮 human 多模态块（``image_blocks`` 为已按跨轮总额分配好的图片块）。

    图片始终按附件顺序跟在首个 text block 后。按 definition 分段的消息在
    `</definition-body>` 前切开，图片落在 body 之内，body 结束标签与 foot 作为
    第二个 text block 跟在图片后（方案 §3.4）。任一 payload 无法稳定恢复时
    立即抛出结构化 422；调用方不会获得半成品 messages，更不会进入 DAB。
    超出图片额度不是恢复失败：原位占位跳过（见 `image_budget.message_image_blocks`）。
    已经落库的旧消息可能带 NUL，不剥掉的话这条对话之后每一轮都会被上游拒收。
    """
    content = expand_html_annotations(strip_nul(content))
    if not image_attachments:
        return HumanMessage(content=content)

    split = split_for_images(content)
    leading, trailing = split if split is not None else (content, "")
    content_blocks: list[dict] = [{"type": "text", "text": leading}]
    # SVG / 非白名单格式（如转码失败的 bmp）由 resolve_attachment_block 原位降级为文本说明。
    if image_blocks is None:
        ctx = {"thread_id": thread_id, "stream_id": stream_id, "model_key": model_key}
        image_blocks = message_image_blocks(image_attachments, historical=historical, **ctx)
    content_blocks.extend(image_blocks)
    if trailing:
        content_blocks.append({"type": "text", "text": trailing})
    return HumanMessage(content=content_blocks)


# 引用上下文块的包裹文案（单一来源，避免散落字面量）。
_CODE_REF_HEADER = (
    "[Referenced code context]\n"
    "Below are code snippets the user selected and referenced in the editor; use this exact context to understand the request:"
)
_CODE_REF_FOOTER = "[End of references]"
_CODE_REF_TRUNCATED_MARK = " (truncated)"


def _format_line_range(start_line: int, end_line: int) -> str:
    """单行 `L12`，多行 `L12-L28`（与前端 formatLineRange 同口径）。"""
    return f"L{start_line}" if start_line == end_line else f"L{start_line}-L{end_line}"


def format_code_references(refs: list[CodeReferenceItem] | None) -> str:
    """把结构化引用渲染成 agent 可读的上下文块；无引用返回空串。

    每条引用输出「文件路径 + 行范围(+截断标记)」标题与 fenced 代码块，代码块
    语言用引用自带的 `language_id`。块整体由 `_CODE_REF_HEADER` /
    `_CODE_REF_FOOTER` 包裹，便于模型识别边界。
    """
    if not refs:
        return ""
    sections: list[str] = [_CODE_REF_HEADER]
    for ref in refs:
        line_range = _format_line_range(ref.start_line, ref.end_line)
        mark = _CODE_REF_TRUNCATED_MARK if ref.truncated else ""
        fence_lang = ref.language_id or ""
        sections.append(f"\nFile: {ref.path} ({line_range}){mark}\n```{fence_lang}\n{ref.text}\n```")
    sections.append(f"\n{_CODE_REF_FOOTER}")
    return "\n".join(sections)


def prepend_code_references(content: str, refs: list[CodeReferenceItem] | None) -> str:
    """把引用上下文块拼到用户输入前；无引用时原样返回。"""
    block = format_code_references(refs)
    if not block:
        return content
    return f"{block}\n\n{content}"


def prepend_references(
    content: str, code_refs: list[CodeReferenceItem] | None, share_refs: ShareRefs, colleague: ColleagueReq = None
) -> str:
    """无 head 的链路（团队 / 任务画布）：代码引用块在前、同事请求与转发引用块随后，再接用户输入。"""
    return prepend_code_references(prepend_share_context(content, share_refs, colleague), code_refs)


def _normalize_chat_mode(raw_mode: str | None) -> str:
    """归一化请求体 chat_mode:plan / chat / agent,未知值回落 agent(向后兼容)。"""
    mode = str(raw_mode or "").strip().lower()
    return mode if mode in REQUEST_MODES else MODE_AGENT


def _resolve_confirmed_plan(req: MessageRequest) -> dict | None:
    # 「修改方案」带的旧方案只是规划依据，不是待执行方案：不进执行上下文 / foot（见 plan_revise）。
    return confirmed_plan(req.plan_context, original_request=req.content)
