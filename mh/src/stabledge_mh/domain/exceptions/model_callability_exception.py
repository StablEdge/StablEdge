from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.model_callability_enum import ModelCallabilityReason
from stabledge_mh.domain.exceptions.base_exception import AppBaseException


class ModelNotCallableError(AppBaseException):
    def __init__(self, reasons: tuple[ModelCallabilityReason, ...]) -> None:
        self.reasons = reasons
        super().__init__(
            code=ErrorCodeEnum.MODEL_NOT_CALLABLE.value,
            message="model is not currently callable",
            status_code=503,
            upstream_error={
                "reason_codes": [reason.value for reason in reasons],
            },
        )


__all__ = ["ModelNotCallableError"]
