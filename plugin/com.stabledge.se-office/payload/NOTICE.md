# SE Office — NOTICE

## 一、原创模板与素材

除第二节列出的 7 个模板外，本插件内置的其余模板（`payload/templates/` 下的 .docx / .xlsx / .pptx）、预览图、
示例卡背景和图标，均由 StablEdge 自行编写生成（生成脚本随 Worker 提供，见 `template.script`）。
这些模板**没有复制或改编任何第三方模板文件**，也不包含第三方的文字、图片或商标。
示例正文中的单位、人名、编号、金额均为虚构的占位内容。在模板中心的详情里，它们的来源显示为「SE Office 原创」。

品牌图标目前是占位图，之后会按设计部门统一的官方示例 logo 标准替换。

## 二、改编自公开许可资料的模板（Third-Party Notices）

下列模板改编自政府机构以开放许可发布的资料。改编内容包括重新排版、统一样式、整理占位符和拆分表格。
原机构的 logo、徽章和图片均已去除。
改编版本**不代表原机构**，原机构也不对其内容作任何保证或背书。
每个模板的目录条目（catalog 中的 `origin` 字段）和文件末尾都写有出处，在模板中心的详情里显示为「来源」。

### UK — Open Government Licence v3.0

These templates contain public sector information licensed under the Open Government Licence v3.0
(https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). © Crown copyright.
They have been modified by SE Office: layout, styles, placeholder fields and table structure.
No endorsement by the original publishers is implied. Logos have been removed: the Acas logo is a trade mark
excluded from the OGL.

| 模板 ID | 名称 | 来源 |
| --- | --- | --- |
| en-job-application | Job Application Form (Acas) | Acas, https://www.acas.org.uk/job-application-form-template |
| en-job-description | Job Description (Acas) | Acas, https://www.acas.org.uk/job-description-templates |
| en-induction | Induction Checklist (Acas) | Acas, https://www.acas.org.uk/template-checklist-for-induction-of-new-staff |
| en-recruitment-checklist | Recruitment Checklist (Acas) | Acas, https://www.acas.org.uk/recruitment-checklist-template |
| en-resignation | Resignation Letter (Acas) | Acas, https://www.acas.org.uk/resignation-letter-template |
| en-risk-assessment | Risk Assessment (HSE) | Health and Safety Executive, https://www.hse.gov.uk/simple-health-safety/risk/risk-assessment-template-and-examples.htm |

许可依据：
- Acas 使用条款 https://www.acas.org.uk/terms ：「Most content on the Acas website is protected under Crown copyright
  and is published under the Open Government Licence (OGL)」。
- HSE 页脚：「All content is available under the Open Government Licence v3.0, except where otherwise stated」。

这些模板的内容以英国法律和实务为准，用于其他国家或地区时需要另行核对。

### Japan — 公共データ利用規約（第1.0版）PDL1.0（CC BY 4.0 互換）

| 模板 ID | 名称 | 出典 |
| --- | --- | --- |
| ja-rireki-mhlw | 履歴書（厚労省様式例） | 出典：厚生労働省ホームページ「公正な採用選考の基本」履歴書様式例（https://kouseisaiyou.mhlw.go.jp/methods.html）を加工して作成 |

- 利用規約：公共データ利用規約（第1.0版） https://www.digital.go.jp/resources/open_data/public_data_license_v1.0
  （厚生労働省 著作権について https://www.mhlw.go.jp/chosakuken/index.html ）
- 本テンプレートは様式例の項目と配置をもとに Excel で作り直したものです。国が作成したものではなく、
  国が内容を保証するものではありません。

## 三、参考的格式规范

以下规范只用来参考版式和栏目结构，例如页面尺寸、页边距、字号层级和栏目顺序。
用到这些规范的模板，内容都是独立撰写的：

| 模板 | 参考规范 |
| --- | --- |
| 通知（红头文件）、请示、工作报告（公文版式） | GB/T 9704—2012《党政机关公文格式》 |
| 履歴書（ja-rireki） | 厚生労働省「履歴書様式例」（令和 3 年 4 月公表） |
| 公文書（通知） | 文化庁「公用文作成の考え方」（令和 4 年）及び一般的な自治体の文書例 |
| 請求書（インボイス対応） | 国税庁「適格請求書等保存方式」の記載事項 |
| 공문서（기안문）、업무 보고서、보도자료 | 행정안전부「행정업무운영 편람」 |
| 급여명세서 | 근로기준법 제48조（임금명세서 기재사항） |
| Business Letter / Memorandum 等英文文书 | 通行的英文商务文书格式（block format），没有特定出处 |

上面列出规范名称，只是为了说明参考来源，并不表示相关机构认可或背书本插件。
模板中的税率和社会保险费率（例如消费税 10%/8%，以及 2025 年韩国 4 대보험的员工负担费率）只是示例默认值，使用前请按最新规定核对。

## 四、字体

模板只**引用**字体名称，不内嵌也不分发任何字体文件。引用的字体包括：
方正小标宋简体、仿宋、宋体、黑体、楷体、微软雅黑、Yu Gothic、Yu Mincho、Malgun Gothic、Times New Roman、Arial、Calibri、Cambria 等。

本机没有对应字体时，Office 会用替代字体显示。例如，在没有方正小标宋简体的电脑上，公文标题会显示为宋体或黑体。

## 五、运行时依赖

生成脚本在用户本机运行时需要以下开源库。这些库不随插件分发，需要用户自行安装：

- python-docx（MIT License）
- openpyxl（MIT License）
- python-pptx（MIT License）
