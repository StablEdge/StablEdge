"""Plan 模式流(`plan_stream.py`)的具名常量。"""

from __future__ import annotations

from app.agent.constants import HARNESS_AUX_LLM_TIMEOUT_SECONDS, LLM_RETRY_BACKOFF_SECONDS

from .sse import STATUS_I18N_PREFIX

#: 单次规划调用的超时秒数：与辅助节点同一预算，覆盖 model-hub 的 15 分钟长思考窗口。
PLAN_LLM_TIMEOUT_SECONDS = HARNESS_AUX_LLM_TIMEOUT_SECONDS
#: Plan 模式下规划就是本轮的主回答，瞬时错误按主回答的退避序列重试。
PLAN_RETRY_BACKOFF_SECONDS: tuple[float, ...] = LLM_RETRY_BACKOFF_SECONDS
#: 模型输出解析不出步骤时最多请求几次（含首次）；仍失败就报错，不用模板步骤冒充。
PLAN_PARSE_MAX_ATTEMPTS = 2
#: `llm_retry` 审计 / 事件的 source 取值。
RETRY_SOURCE_PLAN = "plan"
#: 生成期间的状态行：i18n 引用（`sse.STATUS_I18N_PREFIX` + key），由前端按界面语言翻译；
#: 与前端 `streamPlan.PLAN_STATUS_LINE.GENERATING` 同值。
PLAN_STATUS_GENERATING = f"{STATUS_I18N_PREFIX}plan.statusLine.generating"
