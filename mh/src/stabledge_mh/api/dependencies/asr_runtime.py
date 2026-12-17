"""Dependency keys of the Me build for ``app.api.dependencies.asr_runtime``.

The Me app factory overrides each one through ``dependency_overrides``; the server
builders are not shipped (scripts/me_pack/build_release.py DEPENDENCY_KEY_MODULES).
"""


def get_asr_model_runtime() -> object:
    raise RuntimeError("get_asr_model_runtime is a dependency key in Me; the app factory overrides it")


def get_asr_task_application_service() -> object:
    raise RuntimeError("get_asr_task_application_service is a dependency key in Me; the app factory overrides it")
