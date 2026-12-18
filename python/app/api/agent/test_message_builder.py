"""P7-6 新增 / P7-7/PR3/D2 扩充：`message_builder.py` 纯函数族单测。

LangChain 行为不变锚点（覆盖核心路径）：

- history → LangChain messages（user/assistant/tool 三类）；
- assistant.tool_calls 必须紧随对应 ToolMessage，缺失时补"[结果缺失]"；
- 图片预算：单图 / 整批超限时跳过、不生成 image block；
- chat_mode 大小写归一化、plan_context 透传给 normalize_plan_payload。

图像压缩 / base64 缓存 / 对照组的单测已迁到
`test_image_payload_store.py`（随逻辑迁出 `message_builder`）；本文件只保留
`_build_messages` 对统一接口 image block 的拼装行为断言。
"""

from __future__ import annotations

import io
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import pytest

from app.agent.llm_retry import classify_llm_error
from app.agent.prompts.definition import compose_message
from app.agent.prompts.remote_surface import REMOTE_SURFACE_CONTEXT
from app.agent.services.image_injection import ImageInjectionItem, ImageInjectionResult
from app.api.agent import deps
from app.api.agent.contracts import (
    CodeReferenceItem,
    HistoryItem,
    ImageAttachment,
    MessageRequest,
)
from app.api.agent.message_builder import (
    IMAGE_RECOVERY_ERROR_CODE,
    ImageAttachmentRecoveryRequired,
    _build_messages,
    _build_model_config,
    _ensure_tool_message_pairing,
    _normalize_chat_mode,
    _resolve_image_support,
    format_code_references,
    prepend_code_references,
)
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

_ONE_INJECTED_IMAGE = ImageInjectionResult(
    items=[
        ImageInjectionItem(
            "C:/a.png",
            "injected",
            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": "AAAA"}},
        )
    ]
)


class EnsureToolMessagePairingTests(unittest.TestCase):
    def test_missing_tool_message_is_padded(self) -> None:
        ai = AIMessage(content="ok")
        ai.tool_calls = [
            {"id": "call-1", "name": "shell", "args": {}},
            {"id": "call-2", "name": "fs", "args": {}},
        ]
        msgs = [ai, ToolMessage(content="done", tool_call_id="call-1")]

        result = _ensure_tool_message_pairing(msgs)

        self.assertEqual(len(result), 3)
        self.assertIsInstance(result[2], ToolMessage)
        self.assertEqual(result[2].tool_call_id, "call-2")
        self.assertEqual(result[2].content, "[结果缺失]")

    def test_complete_pair_is_unchanged(self) -> None:
        ai = AIMessage(content="ok")
        ai.tool_calls = [{"id": "call-1", "name": "shell", "args": {}}]
        tool_msg = ToolMessage(content="done", tool_call_id="call-1")
        msgs = [ai, tool_msg]

        result = _ensure_tool_message_pairing(msgs)

        self.assertEqual(len(result), 2)
        self.assertIs(result[0], ai)
        self.assertIs(result[1], tool_msg)

    def test_no_tool_calls_is_unchanged(self) -> None:
        msgs = [HumanMessage(content="hi"), AIMessage(content="hello")]

        result = _ensure_tool_message_pairing(msgs)

        self.assertEqual(len(result), 2)
        self.assertIs(result[0], msgs[0])
        self.assertIs(result[1], msgs[1])

    def test_orphan_tool_message_is_dropped(self) -> None:
        """反方向的破损（结果缺调用）必须整条删除，不是补造 ID。"""
        msgs = [
            HumanMessage(content="hi"),
            ToolMessage(content="stale", tool_call_id="gone"),
            AIMessage(content="hello"),
        ]

        result = _ensure_tool_message_pairing(msgs)

        self.assertEqual([type(m) for m in result], [HumanMessage, AIMessage])

    def test_tool_message_without_id_is_dropped(self) -> None:
        """空 tool_call_id 是非法入站消息（上游报 No tool call found）。"""
        ai = AIMessage(content="ok")
        ai.tool_calls = [{"id": "call-1", "name": "shell", "args": {}}]
        msgs = [ai, ToolMessage(content="done", tool_call_id="")]

        result = _ensure_tool_message_pairing(msgs)

        self.assertEqual(len(result), 2)
        self.assertEqual(result[1].tool_call_id, "call-1")
        self.assertEqual(result[1].content, "[结果缺失]")

    def test_duplicate_result_id_is_deduped(self) -> None:
        ai = AIMessage(content="ok")
        ai.tool_calls = [{"id": "call-1", "name": "shell", "args": {}}]
        msgs = [
            ai,
            ToolMessage(content="first", tool_call_id="call-1"),
            ToolMessage(content="again", tool_call_id="call-1"),
        ]

        result = _ensure_tool_message_pairing(msgs)

        self.assertEqual(len(result), 2)
        self.assertEqual(result[1].content, "first")


class BuildMessagesTests(unittest.TestCase):
    def test_history_to_langchain_messages(self) -> None:
        history = [
            HistoryItem(role="human", content="hi"),
            HistoryItem(
                role="ai",
                content="hello",
                tool_calls=[{"id": "call-1", "name": "shell", "args": {}}],
            ),
            HistoryItem(role="tool", content="result", tool_call_id="call-1"),
        ]

        msgs = _build_messages(history, "follow up")

        self.assertEqual(len(msgs), 4)
        self.assertIsInstance(msgs[0], HumanMessage)
        self.assertIsInstance(msgs[1], AIMessage)
        self.assertIsInstance(msgs[2], ToolMessage)
        self.assertIsInstance(msgs[3], HumanMessage)
        self.assertEqual(msgs[3].content, "follow up")

    def test_screenshot_history_replays_the_attached_image_for_vision_models(self) -> None:
        with mock.patch(
            "app.agent.services.image_injection.inject_images",
            return_value=_ONE_INJECTED_IMAGE,
        ):
            history = [
                HistoryItem(role="human", content="截个图"),
                HistoryItem(
                    role="ai",
                    content="",
                    tool_calls=[{"id": "s1", "name": "take_screenshot", "args": {}}],
                ),
                HistoryItem(role="tool", content="截图已保存: a.png (1 bytes)\n路径: C:/a.png", tool_call_id="s1"),
                HistoryItem(role="ai", content="看到了"),
            ]
            plain = _build_messages(history, "继续")
            vision = _build_messages(history, "继续", supports_vision=True)

        self.assertEqual([type(m).__name__ for m in plain][2:], ["ToolMessage", "AIMessage", "HumanMessage"])
        self.assertIsInstance(vision[3], HumanMessage)
        self.assertTrue(str(vision[3].content[0]["text"]).startswith("[系统自动附图]"))
        self.assertEqual(vision[3].content[1]["type"], "image")
        self.assertEqual(vision[-1].content, "继续")

    def test_orphan_tool_result_is_dropped_not_forwarded(self) -> None:
        """结果引用不到任何调用时整条丢弃：这是上游 400 的头号形态。

        前端头部裁剪 / 压缩降级都可能把工具回合从中间切开，装配层是最后一道
        闸门——绝不能把孤儿 tool_result 原样送出去（也绝不补造调用 ID）。
        """
        history = [
            HistoryItem(role="human", content="hi"),
            HistoryItem(role="ai", content="hello"),
            HistoryItem(role="tool", content="result", tool_call_id="call-1"),
        ]

        msgs = _build_messages(history, "follow up")

        self.assertEqual([type(m) for m in msgs], [HumanMessage, AIMessage, HumanMessage])
        self.assertFalse(any(isinstance(m, ToolMessage) for m in msgs))

    def test_assistant_tool_calls_normalized(self) -> None:
        history = [
            HistoryItem(
                role="ai",
                content="",
                tool_calls=[{"id": "x", "name": "shell", "args": None}],
            ),
            HistoryItem(role="tool", content="ok", tool_call_id="x"),
        ]

        msgs = _build_messages(history, "next")

        self.assertEqual(msgs[0].tool_calls[0]["args"], {})
        self.assertEqual(msgs[0].tool_calls[0]["id"], "x")

    def test_current_human_appended_when_history_last_is_assistant(self) -> None:
        history = [
            HistoryItem(role="human", content="prev"),
            HistoryItem(role="ai", content="prev_resp"),
        ]

        msgs = _build_messages(history, "newq")

        self.assertEqual(len(msgs), 3)
        self.assertEqual(msgs[-1].content, "newq")

    def test_skips_duplicate_trailing_user_when_matches_current(self) -> None:
        """history 末条与 current 相同时不重复追加（前端误编 history 的兜底）。"""
        history = [HistoryItem(role="human", content="same")]

        msgs = _build_messages(history, "same")

        self.assertEqual(len(msgs), 1)
        self.assertIsInstance(msgs[-1], HumanMessage)
        self.assertEqual(msgs[-1].content, "same")

    def test_resume_uses_history_without_appending_fake_user(self) -> None:
        history = [
            HistoryItem(role="human", content="authoritative compact handoff"),
        ]
        msgs = _build_messages(history, "", append_current=False)
        self.assertEqual(len(msgs), 1)
        self.assertEqual(msgs[0].content, "authoritative compact handoff")


class RemoteSurfaceContextTests(unittest.TestCase):
    """远端场景说明进上下文而不是 system prompt，所以位置与内容都由这里锁住。"""

    def test_a_desktop_turn_never_sees_it(self) -> None:
        # 桌面端的人本来就能打开文件、点确认；给他这段说明是纯噪音，还会破坏两端 system 一致。
        msgs = _build_messages(None, "本机提问")
        self.assertEqual(len(msgs), 1)
        self.assertNotIn("<remote_session>", str(msgs[0].content))

    def test_a_remote_turn_gets_it_first_and_unchanged_every_round(self) -> None:
        from app.agent.services.mode_policy import SURFACE_REMOTE

        first = _build_messages(None, "第一轮", surface=SURFACE_REMOTE)
        later = _build_messages(
            [
                HistoryItem(role="human", content="第一轮"),
                HistoryItem(role="ai", content="第一轮回答"),
            ],
            "第二轮",
            surface=SURFACE_REMOTE,
        )

        self.assertEqual(first[0].content, REMOTE_SURFACE_CONTEXT)
        # 位置与内容都必须逐字不变：这条消息在 prompt cache 命中前缀的最前段，挪一个位置或改
        # 一个字，后面整条历史的缓存就全部作废（实测表现为每轮冷启动 + 409）。
        self.assertEqual(later[0].content, REMOTE_SURFACE_CONTEXT)
        self.assertEqual(later[1].content, "第一轮")
        self.assertEqual(later[-1].content, "第二轮")


class ChatModeNormalizationTests(unittest.TestCase):
    def test_plan_mode_recognized_case_insensitively(self) -> None:
        self.assertEqual(_normalize_chat_mode("plan"), "plan")
        self.assertEqual(_normalize_chat_mode("PLAN"), "plan")
        self.assertEqual(_normalize_chat_mode(" Plan "), "plan")

    def test_other_modes_collapse_to_agent(self) -> None:
        self.assertEqual(_normalize_chat_mode("agent"), "agent")
        self.assertEqual(_normalize_chat_mode(""), "agent")
        self.assertEqual(_normalize_chat_mode(None), "agent")
        self.assertEqual(_normalize_chat_mode("garbage"), "agent")
        # Chat 只读模式是合法取值；大小写/空白归一化与 plan 一致。
        self.assertEqual(_normalize_chat_mode("chat"), "chat")
        self.assertEqual(_normalize_chat_mode(" CHAT "), "chat")


def _write_test_png(path: Path, *, size: tuple[int, int] = (16, 16)) -> None:
    """把一张 RGB 小 PNG 写到磁盘——用于 `_build_messages` 图片 block 拼装。"""
    from PIL import Image

    img = Image.new("RGB", size, (255, 0, 0))
    img.save(path, format="PNG")


@pytest.mark.usefixtures("image_roots_in_temp")  # Q161⑧：tmp 登记为合法图片根
class BuildMessagesImageBlockTests(unittest.TestCase):
    """`_build_messages` 对统一接口 image block 的拼装行为（压缩细节见 store 单测）。"""

    def test_image_attachment_becomes_unified_image_block(self) -> None:
        """有可读图片附件时，最后一条 HumanMessage.content 是
        `[{text}, {image, source:{base64,...}}]` 统一接口形态（非 image_url）。"""
        with tempfile.TemporaryDirectory() as tmp:
            png_path = Path(tmp) / "tiny.png"
            _write_test_png(png_path)
            att = ImageAttachment(path=str(png_path), name="tiny.png", mime_type="image/png")

            msgs = _build_messages(None, "看图", [att])

        self.assertEqual(len(msgs), 1)
        human = msgs[-1]
        self.assertIsInstance(human, HumanMessage)
        self.assertIsInstance(human.content, list)
        self.assertEqual(human.content[0], {"type": "text", "text": "看图"})
        block = human.content[1]
        self.assertEqual(block["type"], "image")
        self.assertEqual(block["source"]["type"], "base64")
        self.assertEqual(block["source"]["media_type"], "image/jpeg")
        self.assertTrue(block["source"]["data"])
        self.assertNotIn("image_url", block)

    def test_images_sit_inside_the_definition_body(self) -> None:
        content = compose_message(head={"time": "t"}, body="看图", foot={"notice": "n"})
        with tempfile.TemporaryDirectory() as tmp:
            png_path = Path(tmp) / "tiny.png"
            _write_test_png(png_path)
            att = ImageAttachment(path=str(png_path), name="tiny.png", mime_type="image/png")
            msgs = _build_messages(None, content, [att])

        text_before, image, text_after = msgs[-1].content
        self.assertTrue(text_before["text"].endswith("<definition-body>\n看图"))
        self.assertEqual(image["type"], "image")
        self.assertTrue(text_after["text"].startswith("</definition-body>\n<definition-foot>"))
        self.assertEqual(text_before["text"] + "\n" + text_after["text"], content)

    def test_unreadable_current_image_aborts_message_build(self) -> None:
        """当前图片不可读时也必须在进入 DAB 前明确中止。"""
        att = ImageAttachment(path="nonexistent-xyz.png", name="x.png", mime_type="image/png")

        with self.assertRaises(ImageAttachmentRecoveryRequired) as raised:
            _build_messages(None, "纯文本", [att])

        self.assertEqual(raised.exception.status_code, 422)
        self.assertEqual(raised.exception.detail["code"], IMAGE_RECOVERY_ERROR_CODE)
        self.assertEqual(raised.exception.detail["phase"], "current")
        self.assertTrue(raised.exception.detail["recoverable"])

    def test_current_image_block_matches_next_turn_history_block(self) -> None:
        """同一附件作为当前轮和下一轮 history 时，块顺序与形状逐字一致。"""
        with tempfile.TemporaryDirectory() as tmp:
            png_path = Path(tmp) / "first.png"
            _write_test_png(png_path)
            att = ImageAttachment(path=str(png_path), name="first.png", mime_type="image/png")

            current = _build_messages(None, "第一轮", [att], thread_id="t-shape", supports_vision=True)
            history = [
                HistoryItem(role="human", content="第一轮", image_attachments=[att]),
                HistoryItem(role="ai", content="第一轮回答"),
            ]
            with mock.patch("app.api.agent.image_budget.resolve_attachment_block") as read:
                plain = _build_messages(history, "第二轮", thread_id="t-shape", supports_vision=False)
            read.assert_not_called()
            self.assertEqual(history[0].image_attachments, [att])
            self.assertEqual([m.content for m in plain], ["第一轮", "第一轮回答", "第二轮"])
            following = _build_messages(history, "第二轮", thread_id="t-shape", supports_vision=True)

        self.assertEqual(current[0].content, following[0].content)
        self.assertEqual([block["type"] for block in following[0].content], ["text", "image"])

    def test_two_consecutive_image_turns_keep_first_image_in_history(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            first_path = Path(tmp) / "first.png"
            second_path = Path(tmp) / "second.png"
            _write_test_png(first_path)
            _write_test_png(second_path, size=(12, 12))
            first = ImageAttachment(path=str(first_path), name="first.png")
            second = ImageAttachment(path=str(second_path), name="second.png")

            msgs = _build_messages(
                [
                    HistoryItem(role="human", content="第一轮", image_attachments=[first]),
                    HistoryItem(role="ai", content="第一轮回答"),
                ],
                "第二轮",
                [second],
                thread_id="t-consecutive",
                supports_vision=True,
            )

        self.assertEqual([type(msg) for msg in msgs], [HumanMessage, AIMessage, HumanMessage])
        self.assertEqual([block["type"] for block in msgs[0].content], ["text", "image"])
        self.assertEqual([block["type"] for block in msgs[2].content], ["text", "image"])

    def test_unrecoverable_history_image_aborts_before_current_or_dab(self) -> None:
        missing = ImageAttachment(path="D:/gone/old.png", name="old.png")

        with self.assertRaises(ImageAttachmentRecoveryRequired) as raised:
            _build_messages(
                [HistoryItem(role="human", content="旧问题", image_attachments=[missing])],
                "继续",
                thread_id="t-missing",
                supports_vision=True,
            )

        detail = raised.exception.detail
        self.assertEqual(raised.exception.status_code, 422)
        self.assertEqual(detail["code"], IMAGE_RECOVERY_ERROR_CODE)
        self.assertEqual(detail["recovery_action"], "reattach_images")
        self.assertEqual(detail["phase"], "history")
        self.assertEqual(detail["missing_images"], [{"name": "old.png", "position": 0}])
        self.assertNotIn("D:/gone", str(detail))
        self.assertFalse(classify_llm_error(raised.exception))


class FormatCodeReferencesTests(unittest.TestCase):
    """结构化引用 → agent 可读上下文块。"""

    def test_empty_returns_blank(self) -> None:
        self.assertEqual(format_code_references(None), "")
        self.assertEqual(format_code_references([]), "")

    def test_single_reference_block_shape(self) -> None:
        ref = CodeReferenceItem(
            path="src/a.ts",
            name="a.ts",
            start_line=3,
            end_line=5,
            text="const a = 1;",
            language_id="typescript",
        )
        block = format_code_references([ref])
        self.assertIn("File: src/a.ts (L3-L5)", block)
        self.assertIn("```typescript", block)
        self.assertIn("const a = 1;", block)
        self.assertIn("[End of references]", block)
        # 未截断时不带截断标记。
        self.assertNotIn("(truncated)", block)

    def test_single_line_and_truncated_marker(self) -> None:
        ref = CodeReferenceItem(
            path="/abs/x.py",
            start_line=8,
            end_line=8,
            text="x = 1",
            truncated=True,
        )
        block = format_code_references([ref])
        self.assertIn("(L8)", block)
        self.assertIn("(truncated)", block)

    def test_prepend_puts_block_before_content(self) -> None:
        ref = CodeReferenceItem(path="a.ts", start_line=1, end_line=1, text="x")
        combined = prepend_code_references("帮我改这段", [ref])
        self.assertTrue(combined.startswith("[Referenced code context]"))
        self.assertTrue(combined.endswith("帮我改这段"))

    def test_prepend_without_refs_is_identity(self) -> None:
        self.assertEqual(prepend_code_references("hello", None), "hello")


class ResolveImageSupportTests(unittest.IsolatedAsyncioTestCase):
    """带图请求什么时候可以丢图。

    丢图是破坏性的：模型收到"图没给你"的告知块后，只能如实说看不到，或者退化成用
    analyze_image 去读一个 png。所以它必须建立在"确知这个模型不收图"之上。
    """

    def _request(self, count: int = 1) -> MessageRequest:
        return MessageRequest(
            thread_id="t-1",
            content="这张图里是什么",
            model_key="test-model",
            image_attachments=[ImageAttachment(path=f"D:/tmp/shot{i}.png", name=f"shot{i}.png") for i in range(count)],
        )

    async def test_a_model_that_really_cannot_see_still_drops_them(self) -> None:
        # 反向不变式：确知不支持时必须照旧丢图并告知，否则请求会被上游 400 挡掉。
        async def _no_vision(_key: str) -> dict:
            return {"supports_multimodal": False}

        with mock.patch.object(deps, "_get_engine", return_value=mock.Mock(get_model_profile=_no_vision)):
            images, notice = await _resolve_image_support(self._request(2), "vendor/text-only")
        self.assertIsNone(images)
        self.assertIn("2 image(s)", notice)


class BuildModelConfigTests(unittest.TestCase):
    def test_request_model_becomes_agent_and_roles_may_inherit(self) -> None:
        self.assertEqual(_build_model_config("model-a", None)["agent"], "model-a")

    def test_auto_override_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "concrete model key"):
            _build_model_config("model-a", {"critic": "auto"})


# 顶部预留的 io 引用（保持与 `_iterative_jpeg_encode` 内部 BytesIO 风格一致），
# 防止后续若需要再加 PIL-only 用例时漏掉 import；当前用例不直接使用。
_ = io.BytesIO


if __name__ == "__main__":
    unittest.main()
