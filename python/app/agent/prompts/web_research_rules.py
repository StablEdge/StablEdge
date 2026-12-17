"""联网调研工具选型（search / fetch / browser）。

https 限制、无 Search API Key、单轮调用上限、别与本地 / 技能检索混淆等细节在
web_search / fetch_page 的 description 里。
"""

WEB_RESEARCH_RULES = """\
<web_research>
- Unknown URL: web_search, then fetch_page on 1–3 reliable results.
- Known https URL: fetch_page.
- Login walls, CAPTCHAs, clicking or form filling, or a page the user is looking at: browser. Do not open the \
browser for research that fetch_page can do.
</web_research>"""


def get_web_research_rules() -> str:
    return WEB_RESEARCH_RULES
