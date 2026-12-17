from pydantic import BaseModel


class TokenUsage(BaseModel):
    input_tokens: int
    output_tokens: int
    total_tokens: int


class ChatCompletionResponse(BaseModel):
    trace_id: str
    request_id: str
    output_text: str
    usage: TokenUsage
    provider: str
    provider_model: str
    finish_reason: str
