"""构建形态（StablEdge Me D12）：宿主拉起 sidecar 时注入 ``STABLEDGE_FLAVOR``（``src-tauri/src/sidecar/manager.rs``，
值即 ``flavor.rs`` 的 ``FLAVOR_NAME``）。没注入（开发、单测、codegen）按团队版处理，与 domode 行为相同。

业务代码不直接读这个环境变量：团队版专有的路由经 :mod:`app.api.team_routes` 登记，只在那里看形态。
"""

from __future__ import annotations

import os

FLAVOR_ENV = "STABLEDGE_FLAVOR"
FLAVOR_ME = "me"


def is_me_build() -> bool:
    return os.environ.get(FLAVOR_ENV, "") == FLAVOR_ME
