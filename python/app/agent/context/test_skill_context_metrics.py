from __future__ import annotations

from dataclasses import asdict

from app.agent.context.skill_context_metrics import compute_skill_context_metrics
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage


def test_skill_tool_messages_are_counted_and_duplicates_are_names_only() -> None:
    secret_body = "private progressive section"
    messages = [
        HumanMessage(content="use demo"),
        AIMessage(
            content="",
            tool_calls=[
                {
                    "name": "skill",
                    "id": "skill-1",
                    "args": {"action": "read_section", "skill_name": "demo"},
                },
                {"name": "read", "id": "read-1", "args": {"path": "README.md"}},
            ],
        ),
        ToolMessage(content=secret_body, tool_call_id="skill-1"),
        ToolMessage(content="ordinary output", tool_call_id="read-1"),
    ]

    metrics = compute_skill_context_metrics(
        messages,
        skill_system_chars=123,
        system_skill_names={"demo", "other"},
    )

    assert metrics.skill_system_chars == 123
    assert metrics.skill_tool_message_chars == len(secret_body)
    assert metrics.duplicate_skill_count == 1
    assert secret_body not in str(asdict(metrics))


def test_skill_search_output_counts_chars_without_creating_duplicate_name() -> None:
    output = "demo\nother"
    messages = [
        AIMessage(
            content="",
            tool_calls=[
                {
                    "name": "skill",
                    "id": "skill-search",
                    "args": {"action": "search", "query": "slides"},
                }
            ],
        ),
        ToolMessage(content=output, tool_call_id="skill-search"),
    ]

    metrics = compute_skill_context_metrics(messages, system_skill_names={"demo"})

    assert metrics.skill_tool_message_chars == len(output)
    assert metrics.duplicate_skill_count == 0


def test_unpaired_and_non_skill_tool_messages_are_excluded() -> None:
    messages = [
        AIMessage(
            content="",
            tool_calls=[{"name": "read", "id": "read-1", "args": {"path": "a"}}],
        ),
        ToolMessage(content="read output", tool_call_id="read-1"),
        ToolMessage(content="orphan", tool_call_id="missing"),
    ]

    metrics = compute_skill_context_metrics(messages)

    assert metrics.skill_tool_message_chars == 0
    assert metrics.duplicate_skill_count == 0


def test_structured_content_counts_text_blocks_without_python_repr_overhead() -> None:
    messages = [
        AIMessage(
            content="",
            tool_calls=[{"name": "skill", "id": "skill-1", "args": {"skill_name": "demo"}}],
        ),
        ToolMessage(
            content=[
                {"type": "text", "text": "abc"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,xx"}},
                "de",
            ],
            tool_call_id="skill-1",
        ),
    ]

    metrics = compute_skill_context_metrics(messages)

    assert metrics.skill_tool_message_chars == 5


def test_tool_result_before_reused_call_id_is_not_counted() -> None:
    messages = [
        ToolMessage(content="orphan", tool_call_id="reused"),
        AIMessage(
            content="",
            tool_calls=[{"name": "skill", "id": "reused", "args": {"skill_name": "demo"}}],
        ),
        ToolMessage(content="valid", tool_call_id="reused"),
    ]

    metrics = compute_skill_context_metrics(messages, system_skill_names={"demo"})

    assert metrics.skill_tool_message_chars == len("valid")
    assert metrics.duplicate_skill_count == 1
