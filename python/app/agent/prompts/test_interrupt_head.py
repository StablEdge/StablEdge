from app.agent.prompts.definition import DEFINITION_PROTOCOL
from app.agent.prompts.interrupt_head import interrupt_value


def test_no_record_means_the_key_does_not_apply() -> None:
    assert interrupt_value(None) is None
    assert interrupt_value({"reason": ""}) is None


def test_a_stopped_tool_call_says_the_result_never_came_back() -> None:
    record = {"reason": "user_stop", "stage": "tool", "tools": ["terminal"], "partial_output": True}
    assert (
        interrupt_value(record)
        == "user_stop · while running terminal (started; no result came back) · the partial reply already output is kept in history"
    )


def test_an_approval_wait_is_not_claimed_as_executed() -> None:
    record = {"reason": "app_exit", "stage": "tool", "tools": ["file_write"], "approval_requested": True}
    assert interrupt_value(record) == (
        "app_exit · while running file_write (user approval was requested; neither the approval nor the result came back)"
        " · the app exited or was aborted during this turn"
    )


def test_upstream_errors_carry_status_retries_and_the_streak() -> None:
    record = {
        "reason": "upstream_error",
        "stage": "generating",
        "upstream_status": 529,
        "retries": 3,
        "prior_interrupts": 2,
    }
    assert interrupt_value(record) == (
        "upstream_error · while generating the reply · provider returned 529, retried 3 times"
        " · interrupted 2 times in a row before this"
    )


def test_internal_errors_keep_a_one_line_detail_and_unknown_reasons_pass_through() -> None:
    assert interrupt_value({"reason": "internal_error", "detail": "boom\n  again"}) == (
        "internal_error · before the reply started · internal error: boom again"
    )
    assert interrupt_value({"reason": "future_reason", "stage": "generating"}) == (
        "future_reason · while generating the reply"
    )


def test_workflow_stops_are_not_described_as_the_user_stopping() -> None:
    assert interrupt_value({"reason": "task_timeout", "stage": "generating"}) == (
        "task_timeout · while generating the reply"
        " · the workflow node hit its time limit and the task runtime stopped this turn"
    )
    assert interrupt_value({"reason": "task_cancel"}) == (
        "task_cancel · before the reply started · the workflow run was cancelled, so this node's turn was stopped"
    )


def test_the_protocol_explains_the_key() -> None:
    assert "interrupt means the last turn ended abnormally" in DEFINITION_PROTOCOL
    assert "do not redo side-effecting steps by default" in DEFINITION_PROTOCOL
