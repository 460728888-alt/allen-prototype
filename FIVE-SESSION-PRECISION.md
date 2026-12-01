# 一周盈利率和开源项目对照

本批试验以次日开盘入场、五个交易日计划收盘退出后扣除 0.30% 的盈利比例为主，另看 0.60% 成本、同日对照、区间和亏损风险。每天最多一只，允许整天无信号。预计无法入场或退出未决的记录保留，不拿下一名替换。持有期有重叠，用按日期分块估算的不确定区间。历史股票池缺退市股和当时完整成分，成交按日线近似。

- 参考 [Qlib 的滚动切分和标签截断](https://github.com/microsoft/qlib/blob/54355232463878d2eebb91fe0ee5fa7fa1f5976c/qlib/workflow/task/gen.py#L128)，训练只用 2021–2022 年，门槛只用 2023 年，2024 年留出，2025 年复核。每段的入场和最迟可退出日都留在本段。旧研究封存的 2026 年数据不进入训练或回测。
- 参考 [qstock 的相对强度对照](https://github.com/tkfy920/qstock/blob/d710191e93184c51e14be036127511dac0df2a36/stock/stock_pool.py#L94)，加入同日按近 20 日强弱排序的简单基准。保持停牌、缺失和异常口径。
- 参考 [现有订单在交付新日线给策略前撮合的 VeighNa 流程](https://github.com/vnpy/vnpy/blob/c6e231caf32b7fc97e6459817fff66458cf7e7c4/vnpy/alpha/strategy/backtesting.py#L607)，保留先信号、后模拟入场的顺序。日线不能验证实际撮合、涨跌停队列或历史 ST 状态。
- 参考 [AKShare 腾讯日线的实际返回字段](https://github.com/akfamily/akshare/blob/2864afc111ae6ffdbfd64673f4ba649af5a96926/akshare/stock/quote/stock_hist_tx.py#L70)，做独立验价探针，检查同市场、同日期的真实不复权字段。单个样本核验不足以上线替代数据源。

短期确认规则先确认前一日缩量和整理，再用次日收盘价、当天量能与已保存的突破参考比较。除权或其他公司行动导致的价尺变化会阻断这项比较。

模型比较使用正则逻辑回归和固定浅树。阈值只在 2023 年对每天第一名的四个固定分位点做选择，候选至少 40 笔模拟完成、覆盖三个季度、信号天数占比至少 10%。先于留出集写出锁定的模型与门槛。达到 70% 的研究门槛还需要正的压力成本均值、希少未决记录、日期区间及与原榜首对照。模型分数仅用于研究排序。

## 用户提供的 10 个开源项目

下表基于实际查看的 README 和对应源码，属于功能核查。各仓库的产品界面、交易服务和自述业绩没有纳入 Allen 的同样本成绩比较。

| 项目 | 实际核对到的能力和边界 | 可在 Allen 使用的做法 |
|---|---|---|
| OpenBB | 原地址已迁移。开源部分提供统一数据查询和数据源接口，企业研究界面另有产品。核对的开源部分没有给出 A 股五日预测验证。 | 数据源、股票代码、复权、截止时间、失败状态使用统一口径。[查询源码](https://github.com/openbq-org/OpenBB/blob/develop/openbb_platform/core/openbb_core/provider/query_executor.py) |
| daily_stock_analysis | 有 A 股等多市场路由、定时任务和历史分析界面。AI 分析与通知取决于个人配置。 | 借鉴每天自动跑批和简短决策仪表盘，首页突出确认与失效条件。[定时任务](https://github.com/ZhuLinsen/daily_stock_analysis/blob/main/.github/workflows/00-daily-analysis.yml) |
| financial-services | 有财务分析与财报研究流程，已读例子偏美股 SEC，部分连接器需要凭据或订阅。 | 借鉴财报日期、原文和逐条引用，在 A 股用交易所公告与巨潮资料核实。[财报流程](https://github.com/anthropics/financial-services/blob/main/plugins/vertical-plugins/equity-research/commands/earnings.md) |
| Vibe-Trading | 有 A 股回测引擎、普通板块涨跌幅、下单单位、费用和 T+1，也有先训练选型再留出检验的流程。代码中的普通板块规则仍有历史 ST 和新股等例外。 | 优先借鉴成交假设、冻结后的验证与留档。A 股日线备用源先做独立验价。[成交机制](https://github.com/HKUDS/Vibe-Trading/blob/main/agent/backtest/engines/china_a.py) · [验证流程](https://github.com/HKUDS/Vibe-Trading/blob/main/agent/src/research_lab/studies.py) |
| AI-Trader | 有模拟交易、信号记录和服务端。已读价格路由含美股、加密货币和 Polymarket，未见对应沪深路由。 | 信号先保存方向、时限、原始条件和失效原因，再对照结果。[信号源码](https://github.com/HKUDS/AI-Trader/blob/main/service/server/signal_quality.py#L77) |
| ai-berkshire | 有价值投资工作流和独立财务数字核对代码。 | 个股档案优先核对原始财报，显示不同来源的财务差异。[财务核对](https://github.com/xbtlin/ai-berkshire/blob/1a4a447271560531f504eac997b8674b2766ae8a/tools/financial_rigor.py#L180) |
| a-stock-data | 有 A 股多源日线、通达信盘后数据、复权方式，以及历史停牌与 ST 资料的取法。 | 双源检查日线，再验证历史可交易状态、复权和成交量单位。[腾讯日线](https://github.com/simonlin1212/a-stock-data/blob/0121f1ed0fa44025c13f96cb8b03062b31fc3938/SKILL.md#L1274) · [历史停牌与ST](https://github.com/simonlin1212/a-stock-data/blob/0121f1ed0fa44025c13f96cb8b03062b31fc3938/SKILL.md#L4125) |
| OpenAlice | 本地研究工作区，有研究任务和交易草稿审批。已核对的沪深行情连接需要长桥凭据。 | 采用任务记录和人工复核交互，个人研究资料留本地。[沪深连接器](https://github.com/TraderAlice/OpenAlice/blob/91a316db2da9c6e4d15a9911c3d66e97af07fd24/services/uta/src/domain/trading/brokers/longbridge/LongbridgeBroker.ts#L4) |
| UZI-Skill | 有 A 股研究与观察筛选，行情质量、流动性及执行条件有专门检查。仓库注明门槛未以收益验证。 | 不足、过期和异常时暂停候选，明确显示哪项检查没过。[发布检查](https://github.com/wbh604/UZI-Skill/blob/1306528f989987a79547d550f206ad93e48c5772/skills/deep-analysis/scripts/lib/daily_screen/execution.py#L20) |
| serenity-skill | 有 A 股产业链研究示例和证据分级，主要产出研究线索。 | 补充产业链位置、收入关联、反面证据、具体失效条件。[证据方法](https://github.com/muxuuu/serenity-skill/blob/193e409c6ec6acad8e52c29c0570470ed83e3eae/references/evidence-ladder.md#L33) |

## 已完成的检验

两种模型使用 12,042 条可模拟完成的训练记录。锁定的逻辑回归方案在 2024 只选 25 个交易日，扣费盈利率 52.00%，原榜首 224 笔为 50.00%。在 2025 复核中，方案选出 40 次，38 次可模拟完成，其中 24 次扣费后盈利，比例 63.16%。同期原榜首 232 笔为 49.57%。方案 2025 日期分块区间为 44.12%–79.31%，最差单笔扣费收益为 −13.53%。没有通过 70% 的研究门槛。按前一日整理、次日放量突破的单独规则，2024 有 14 笔、盈利率 57.14%，2025 有 31 笔、盈利率 48.39%。[回测报告和逐条记录](https://github.com/460728888-alt/allen-prototype/actions/runs/46610688399)

腾讯与东方财富分别查询 2026 年 12 月 1 日同一市场、同一日期的四只股票，当日开高低收一致。之前被拦截的两只股票，宁德时代开盘价均为 215.00 元（Yahoo 的旧响应为 206.00 元），东山精密均为 87.67 元（Yahoo 的旧响应为 72.55 元）。这次检查了同日原始价格，没有验证全市场历史窗口、复权和成交量，因此结果只作备用行情的研究证据。[行情交叉核验](https://github.com/460728888-alt/allen-prototype/actions/runs/46610909787)
