"""Dependency keys of the Me build for ``app.api.dependencies.text_gateway``.

The Me app factory overrides each one through ``dependency_overrides``; the server
builders are not shipped (scripts/me_pack/build_release.py DEPENDENCY_KEY_MODULES).
"""


def get_chat_completions_application_service() -> object:
    raise RuntimeError("get_chat_completions_application_service is a dependency key in Me; the app factory overrides it")


def get_files_application_service() -> object:
    raise RuntimeError("get_files_application_service is a dependency key in Me; the app factory overrides it")


def get_messages_application_service() -> object:
    raise RuntimeError("get_messages_application_service is a dependency key in Me; the app factory overrides it")


def get_responses_application_service() -> object:
    raise RuntimeError("get_responses_application_service is a dependency key in Me; the app factory overrides it")
