"""Harness 节点单测:start 降级 / review 四路径(pass、fail、超限强制放行、
解析失败放行)/ 图路由判定。"""

from __future__ import annotations

import unittest
from unittest.mock import patch

from app.agent.constants import (
    HARNESS_AUX_RETRY_BACKOFF_SECONDS,
    HARNESS_PLANNER_CONTEXT_MAX_CHARS,
    HARNESS_PLANNER_MSG_MAX_CHARS,
    HARNESS_PLANNER_TRUNCATION_SUFFIX,
    MAX_REVIEW_RETRIES,
    TODO_STATUS_COMPLETED_UNVERIFIED,
)
from app.agent.graph import _should_continue, route_after_tools
from app.agent.nodes import harness
from app.agent.nodes.critic import make_review_node
from app.agent.nodes.harness import (
    build_planner_context,
    make_start_node,
    route_after_review,
    route_entry,
)
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage


class _FakeLLM:
    def __init__(self, content: str):
        self._content = content

    async def ainvoke(self, messages):
        return AIMessage(content=self._content)


class _FakeEngine:
    """get_model 返回固定回复的假 engine(review/end 的 LLM 调用)。"""

    def __init__(self, content: str):
        self._content = content

    async def get_model(self, model_id: str):
        return _FakeLLM(self._content)


def _harness_state(**overrides) -> dict:
    state = {
        "messages": [
            HumanMessage(content="做报表"),
            AIMessage(content="已完成：生成了 output.xlsx"),
        ],
        "tool_results": [
            {
                "tool_call_id": "tc-1",
                "tool_name": "file_create",
                "tool_input": {},
                "output": "created output.xlsx",
                "success": True,
                "duration_ms": 5,
            }
        ],
        "model_config": {"agent": "test-model"},
        "harness": True,
        "plan_id": "plan-1",
        "plan_todos": [
            {
                "id": "todo-1",
                "content": "生成报表",
                "status": "awaiting_review",
                "submission_id": "sub-1",
            },
            {"id": "todo-2", "content": "校验数据", "status": "pending"},
        ],
        "task_brief": "# 任务说明书",
        "current_todo_index": 0,
        "review_feedback": "",
        "review_retry_count": 0,
        "reviewed_tool_results_count": 0,
        "current_evidence_manifest": {"schema_version": 1, "todo_id": "todo-1"},
        "todo_submissions": {
            "todo-1": [
                {
                    "submission_id": "sub-1",
                    "plan_id": "plan-1",
                    "todo_id": "todo-1",
                    "review_attempt": 1,
                    "summary": "生成了 output.xlsx",
                    "evidence": {"files_changed": [{"path": "output.xlsx"}]},
                }
            ]
        },
        "review_history": {},
    }
    state.update(overrides)
    return state


class ReviewNodeTests(unittest.IsolatedAsyncioTestCase):
    async def test_text_reply_without_explicit_submission_is_not_reviewed(self) -> None:
        engine = _FakeEngine('{"verdict": "pass", "reason": "不应被调用", "feedback": ""}')
        node = make_review_node(engine)
        update = await node(
            _harness_state(
                plan_todos=[{"id": "todo-1", "content": "生成报表", "status": "in_progress"}],
            )
        )
        self.assertEqual(update, {})

    async def test_pass_advances_to_next_todo(self) -> None:
        engine = _FakeEngine('{"verdict": "pass", "reason": "证据齐全", "feedback": ""}')
        node = make_review_node(engine)
        update = await node(_harness_state())
        self.assertEqual(update["current_todo_index"], 1)
        self.assertEqual(update["plan_todos"][0]["status"], "completed")
        self.assertEqual(update["plan_todos"][1]["status"], "in_progress")
        self.assertEqual(update["review_retry_count"], 0)
        # 下一个 todo 指针以一条短消息回流主循环。
        self.assertEqual(len(update["messages"]), 1)
        self.assertIn("校验数据", update["messages"][0].content)

    async def test_pass_on_last_todo_emits_no_pointer(self) -> None:
        engine = _FakeEngine('{"verdict": "pass", "reason": "ok", "feedback": ""}')
        node = make_review_node(engine)
        state = _harness_state(
            plan_todos=[
                {
                    "id": "todo-1",
                    "content": "生成报表",
                    "status": "awaiting_review",
                    "submission_id": "sub-1",
                }
            ],
        )
        update = await node(state)
        self.assertEqual(update["current_todo_index"], 1)
        self.assertNotIn("messages", update)

    async def test_fail_returns_feedback_and_counts_retry(self) -> None:
        engine = _FakeEngine('{"verdict": "fail", "reason": "缺少产物", "feedback": "请先创建 output.xlsx"}')
        node = make_review_node(engine)
        update = await node(_harness_state())
        self.assertEqual(update["review_retry_count"], 1)
        self.assertEqual(update["review_feedback"], "请先创建 output.xlsx")
        # 指针不推进,整改意见以短消息回流。
        self.assertNotIn("current_todo_index", update)
        self.assertIn("缺少产物", update["messages"][0].content)
        self.assertIn("请先创建 output.xlsx", update["messages"][0].content)

    async def test_fail_over_retry_limit_marks_unverified(self) -> None:
        engine = _FakeEngine('{"verdict": "fail", "reason": "仍缺产物", "feedback": "再修"}')
        node = make_review_node(engine)
        update = await node(_harness_state(review_retry_count=MAX_REVIEW_RETRIES))
        self.assertEqual(update["current_todo_index"], 1)
        self.assertEqual(update["plan_todos"][0]["status"], TODO_STATUS_COMPLETED_UNVERIFIED)

    async def test_unparseable_verdict_marks_unverified(self) -> None:
        engine = _FakeEngine("我觉得做得不错。")
        node = make_review_node(engine)
        update = await node(_harness_state())
        self.assertEqual(update["current_todo_index"], 1)
        self.assertEqual(update["plan_todos"][0]["status"], TODO_STATUS_COMPLETED_UNVERIFIED)

    async def test_llm_failure_marks_unverified(self) -> None:
        class _BoomEngine:
            async def get_model(self, model_id: str):
                raise RuntimeError("backend down")

        node = make_review_node(_BoomEngine())
        update = await node(_harness_state())
        self.assertEqual(update["current_todo_index"], 1)
        self.assertEqual(update["plan_todos"][0]["status"], TODO_STATUS_COMPLETED_UNVERIFIED)


class StartNodeTests(unittest.IsolatedAsyncioTestCase):
    async def test_start_writes_brief_todos_and_pointer(self) -> None:
        plan = {
            "plan_id": "p1",
            "title": "做报表",
            "goal": "产出报表",
            "summary": "生成并校验",
            "constraints": [],
            "success_criteria": ["output.xlsx 存在"],
            "todos": [
                {"id": "todo-1", "content": "生成报表", "status": "pending"},
                {"id": "todo-2", "content": "校验数据", "status": "pending"},
                {"id": "todo-3", "content": "交付报表", "status": "pending"},
            ],
        }

        async def _fake_generate_plan(*args, **kwargs):
            return plan

        node = make_start_node(engine=None)
        with patch.object(harness, "generate_plan", _fake_generate_plan):
            update = await node(_harness_state(plan_todos=[], task_brief=""))
        self.assertEqual(len(update["plan_todos"]), 3)
        self.assertEqual(update["plan_todos"][0]["status"], "in_progress")
        self.assertIn("output.xlsx 存在", update["task_brief"])
        self.assertEqual(update["current_todo_index"], 0)
        # 第一个 todo 指针以短消息进主流。
        self.assertIn("生成报表", update["messages"][0].content)

    async def test_start_failure_degrades_to_lite(self) -> None:
        async def _boom(*args, **kwargs):
            raise RuntimeError("planner down")

        node = make_start_node(engine=None)
        with patch.object(harness, "generate_plan", _boom):
            update = await node(_harness_state(plan_todos=[], task_brief=""))
        self.assertEqual(update, {"harness": False})

    async def test_start_empty_todos_degrades_to_lite(self) -> None:
        async def _empty(*args, **kwargs):
            return {"todos": []}

        node = make_start_node(engine=None)
        with patch.object(harness, "generate_plan", _empty):
            update = await node(_harness_state(plan_todos=[], task_brief=""))
        self.assertEqual(update, {"harness": False})

    async def test_start_fewer_than_three_todos_degrades_to_lite(self) -> None:
        async def _too_small(*args, **kwargs):
            return {
                "plan_needed": True,
                "todos": [
                    {"id": "todo-1", "content": "修改实现", "status": "pending"},
                    {"id": "todo-2", "content": "运行验证", "status": "pending"},
                ],
            }

        node = make_start_node(engine=None)
        with patch.object(harness, "generate_plan", _too_small):
            update = await node(_harness_state(plan_todos=[], task_brief=""))
        self.assertEqual(update, {"harness": False})

    async def test_start_plan_not_needed_degrades_to_lite(self) -> None:
        # 编排必要性裁决:planner 判定问候/能力询问/续行不需要编排 →
        # 本轮降级 Lite,agent 直答,不进 review/end 循环。
        async def _no_plan(*args, **kwargs):
            return {"plan_needed": False, "skip_reason": "问候语,直接回答即可", "todos": []}

        node = make_start_node(engine=None)
        with patch.object(harness, "generate_plan", _no_plan):
            update = await node(_harness_state(plan_todos=[], task_brief=""))
        self.assertEqual(update, {"harness": False})

    async def test_start_bounds_planner_context_and_passes_aux_keys(self) -> None:
        # 根因修复:planner 输入受控截断(不灌入上一轮大产物),辅助节点用独立
        # 零重试预算 + 带 thread_id/model_key(现状日志为空 thread= model=)。
        captured: dict = {}

        async def _fake_generate_plan(engine, *, messages, model_config, original_request, system_prompt):
            captured["messages"] = messages
            captured["original_request"] = original_request
            return {"todos": [{"id": "todo-1", "content": "x", "status": "pending"}]}

        recorded: dict = {}

        async def _spy(invoke, **kwargs):
            recorded.update(kwargs)
            return await invoke()

        huge_human = "h" * (HARNESS_PLANNER_MSG_MAX_CHARS + 4000)
        state = _harness_state(
            messages=[
                HumanMessage(content=huge_human),
                AIMessage(content="y" * (HARNESS_PLANNER_MSG_MAX_CHARS + 4000)),
            ],
            plan_todos=[],
            task_brief="",
            model_config={"agent": "test-model", "planner": "planner-model"},
        )
        node = make_start_node(engine=None)
        with (
            patch.object(harness, "generate_plan", _fake_generate_plan),
            patch.object(harness, "ainvoke_with_retry", _spy),
        ):
            await node(state, {"configurable": {"thread_id": "thread-7"}})

        # planner 收到的每条消息都已被截断,不含 thread 全量大产物。
        for msg in captured["messages"]:
            self.assertLessEqual(
                len(msg.content),
                HARNESS_PLANNER_MSG_MAX_CHARS + len(HARNESS_PLANNER_TRUNCATION_SUFFIX),
            )
        self.assertTrue(captured["original_request"].startswith("h"))
        # 辅助节点专属重试预算 + 关联键已透传。
        self.assertEqual(recorded["backoff"], HARNESS_AUX_RETRY_BACKOFF_SECONDS)
        self.assertEqual(recorded["model_key"], "planner-model")
        self.assertEqual(recorded["thread_id"], "thread-7")

    async def test_start_planner_sees_deep_memory_only(self) -> None:
        captured: dict = {}

        async def _fake_generate_plan(engine, *, system_prompt, **kwargs):
            captured["system_prompt"] = system_prompt
            return {"todos": []}

        state = _harness_state(
            plan_todos=[],
            task_brief="",
            long_term_memory="## 当前项目 · 深刻记忆\n- 接口走 MH\n\n## 经验记忆目录\n- [a1b2c3d4] 踩坑",
            long_term_memory_deep="## 当前项目 · 深刻记忆\n- 接口走 MH",
        )
        node = make_start_node(engine=None)
        with patch.object(harness, "generate_plan", _fake_generate_plan):
            await node(state)

        self.assertIn("<long_term_memory>", captured["system_prompt"])
        self.assertIn("接口走 MH", captured["system_prompt"])
        self.assertNotIn("a1b2c3d4", captured["system_prompt"])


class PlannerContextTests(unittest.TestCase):
    def test_oversized_message_truncated_with_marker(self) -> None:
        huge = "x" * (HARNESS_PLANNER_MSG_MAX_CHARS + 5000)
        out = build_planner_context([HumanMessage(content=huge)])
        self.assertEqual(len(out), 1)
        self.assertTrue(out[0].content.endswith(HARNESS_PLANNER_TRUNCATION_SUFFIX))
        self.assertLessEqual(
            len(out[0].content),
            HARNESS_PLANNER_MSG_MAX_CHARS + len(HARNESS_PLANNER_TRUNCATION_SUFFIX),
        )

    def test_total_budget_drops_oldest_messages(self) -> None:
        # 5 条都接近单条上限:整体额度封顶,较旧消息被丢弃,与 thread 体量解耦。
        msgs = [HumanMessage(content="a" * HARNESS_PLANNER_MSG_MAX_CHARS) for _ in range(5)]
        out = build_planner_context(msgs)
        self.assertLess(len(out), 5)
        total = sum(len(m.content) for m in out)
        self.assertLessEqual(
            total,
            HARNESS_PLANNER_CONTEXT_MAX_CHARS + len(out) * len(HARNESS_PLANNER_TRUNCATION_SUFFIX),
        )

    def test_tool_turn_flattened_to_text_without_orphan_result(self) -> None:
        """工具回合折成纯文本:planner payload 里不留任何 tool_use/tool_result。

        旧实现剥离 ``AIMessage.tool_calls`` 却保留 ``ToolMessage`` 与其
        ``tool_call_id``,是确定性的孤儿结果——Complex sticky 第二轮起 planner
        请求必然被上游 400 拒收后静默降级 Lite（跨仓联调根因）。
        """
        call = AIMessage(content="要查一下")
        call.tool_calls = [{"id": "tc-9", "name": "grep", "args": {}}]
        out = build_planner_context([call, ToolMessage(content="hit", tool_call_id="tc-9")])

        self.assertFalse(any(isinstance(m, ToolMessage) for m in out))
        self.assertFalse(any(getattr(m, "tool_calls", None) for m in out))
        self.assertIn("grep", out[-1].content)
        self.assertIn("hit", out[-1].content)

    def test_orphan_tool_result_dropped_from_planner_context(self) -> None:
        out = build_planner_context(
            [HumanMessage(content="做点事"), ToolMessage(content="z" * 9000, tool_call_id="tc-9")]
        )

        self.assertEqual([type(m) for m in out], [HumanMessage])


class EndNodeTests(unittest.IsolatedAsyncioTestCase):
    async def test_summary_written_to_own_key_not_messages(self) -> None:
        # 铁律:end 产物只写独立键,不进 messages(SSE harness_summary 送达前端)。
        from app.agent.nodes.harness import make_end_node

        engine = _FakeEngine("已完成报表生成，产物 output.xlsx。")
        node = make_end_node(engine)
        update = await node(
            _harness_state(
                current_todo_index=2,
                plan_todos=[
                    {"id": "todo-1", "content": "生成报表", "status": "completed", "review_reason": "ok"},
                    {"id": "todo-2", "content": "校验数据", "status": "completed", "forced_pass": True},
                ],
            )
        )
        self.assertEqual(update, {"final_summary": "已完成报表生成，产物 output.xlsx。"})
        self.assertNotIn("messages", update)

    async def test_end_failure_skips_summary(self) -> None:
        from app.agent.nodes.harness import make_end_node

        class _BoomEngine:
            async def get_model(self, model_id: str):
                raise RuntimeError("backend down")

        node = make_end_node(_BoomEngine())
        update = await node(_harness_state())
        self.assertEqual(update, {})


class RoutingTests(unittest.TestCase):
    def test_route_entry(self) -> None:
        self.assertEqual(route_entry({"harness": True}), "harness_start")
        self.assertEqual(route_entry({"harness": False}), "agent")
        # Task Builder 与 Complex 编排正交隔离，即使上游传入 harness=True
        # 也必须直进专属 ReAct agent。
        self.assertEqual(
            route_entry({"harness": True, "task_builder": True}),
            "agent",
        )
        # 子图 / 旧请求不带键 → 天然 Lite。
        self.assertEqual(route_entry({}), "agent")

    def test_should_continue_requires_explicit_submission(self) -> None:
        done_msg = AIMessage(content="完成")
        self.assertEqual(_should_continue({"messages": [done_msg], "harness": True}), "end")
        self.assertEqual(_should_continue({"messages": [done_msg], "harness": False}), "end")
        self.assertEqual(_should_continue({"messages": [done_msg]}), "end")
        self.assertEqual(
            _should_continue({"messages": [done_msg], "plugin_bindings": [{"instance_id": "x"}]}),
            "plugin_guard",
        )

    def test_route_after_tools_enters_review_only_when_awaiting(self) -> None:
        self.assertEqual(
            route_after_tools(
                {
                    "harness": True,
                    "current_todo_index": 0,
                    "plan_todos": [{"status": "awaiting_review"}],
                }
            ),
            "review",
        )
        self.assertEqual(
            route_after_tools(
                {
                    "harness": True,
                    "current_todo_index": 0,
                    "plan_todos": [{"status": "in_progress"}],
                }
            ),
            "agent",
        )

    def test_should_continue_max_iterations_fuse_unchanged(self) -> None:
        # 全局熔断:即便 harness,带 tool_calls 且超限也直接 end。
        msg = AIMessage(content="", tool_calls=[{"name": "read", "args": {}, "id": "tc"}])
        state = {"messages": [msg], "harness": True, "max_iterations": 2, "iteration": 2}
        self.assertEqual(_should_continue(state), "end")

    def test_route_after_review(self) -> None:
        todos = [{"id": "t1", "content": "a", "status": "completed"}]
        self.assertEqual(route_after_review({"plan_todos": todos, "current_todo_index": 1}), "harness_end")
        self.assertEqual(route_after_review({"plan_todos": todos, "current_todo_index": 0}), "agent")


class UnverifiedStatusTests(unittest.IsolatedAsyncioTestCase):
    async def test_unverified_status_used_in_event(self) -> None:
        captured: list[tuple[str, dict]] = []

        async def _capture(name, payload, **_kwargs):
            captured.append((name, payload))

        engine = _FakeEngine('{"verdict": "fail", "reason": "缺", "feedback": "补"}')
        node = make_review_node(engine)
        with patch.object(harness, "dispatch", _capture):
            await node(_harness_state(review_retry_count=MAX_REVIEW_RETRIES))
        statuses = [p.get("status") for _, p in captured]
        self.assertIn(TODO_STATUS_COMPLETED_UNVERIFIED, statuses)


if __name__ == "__main__":
    unittest.main()
