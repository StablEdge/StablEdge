from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.api.agent.contracts import MessageRequest, ThreadTitleGenerateRequest
from app.llm.model_key import require_concrete_model_key


@pytest.mark.parametrize("value", ["", "   ", "auto", " AUTO "])
def test_concrete_model_key_rejects_empty_and_auto(value: str) -> None:
    with pytest.raises(ValueError, match="concrete model key"):
        require_concrete_model_key(value)


def test_concrete_model_key_is_trimmed() -> None:
    assert require_concrete_model_key("  model-a  ") == "model-a"


@pytest.mark.parametrize("request_type", [MessageRequest, ThreadTitleGenerateRequest])
def test_llm_request_requires_model_key(request_type) -> None:
    with pytest.raises(ValidationError) as exc_info:
        if request_type is MessageRequest:
            request_type(thread_id="thread", content="hello")
        else:
            request_type(first_user_message="hello")
    assert exc_info.value.errors()[0]["loc"] == ("model_key",)


@pytest.mark.parametrize("value", ["", "auto"])
def test_llm_request_rejects_non_concrete_model_key(value: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        MessageRequest(thread_id="thread", content="hello", model_key=value)
    error = exc_info.value.errors()[0]
    assert error["loc"] == ("model_key",)
    assert error["type"] == "value_error"
