"""Normalized structures consumed by the injectable context-token estimator."""

from stabledge_mh.application.commands.chat_completions_create_command import (
    ChatCompletionsCreateCommand,
)
from stabledge_mh.application.commands.messages_create_command import MessagesCreateCommand
from stabledge_mh.application.commands.responses_create_command import ResponsesCreateCommand


def messages_context_payload(command: MessagesCreateCommand) -> dict:
    return {
        "system": command.system,
        "messages": command.messages,
        "tools": command.tools,
    }


def chat_context_payload(command: ChatCompletionsCreateCommand) -> dict:
    return {"messages": [{"role": item.role, "content": item.content} for item in command.messages]}


def responses_context_payload(command: ResponsesCreateCommand) -> dict:
    return {
        "instructions": command.instructions,
        "input": command.input,
        "tools": command.tools,
    }


__all__ = [
    "chat_context_payload",
    "messages_context_payload",
    "responses_context_payload",
]
