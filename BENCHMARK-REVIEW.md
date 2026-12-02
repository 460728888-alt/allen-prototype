# 本轮对标核查

核查日期：2026-11-09。

选择 Zacks Rank 作为主要方法和成绩披露对标：https://go.zackspro.com/rank-disclosure 。它说明使用当时客户可见名单计算假设等权组合表现、月度/周度换仓方式、缺价样本排除、成本遗漏及部分期间的会计师审验。不能将这些说成实盘可得收益、全部2026历史已审计或A股一周上涨概率。

本次未取得可免费逐股复现的同市场历史评级，且官方页面部分当前截止日期留空。因此不摘取对方收益数字做跨市场排名，不承诺预测已经超越。借鉴公开研究原则，不复制闭源模型、会员内容或品牌设计。

本批落地：复用已有冻结五日摘要补齐成本情景、同日匹配基准、探索区间、分季度与材料状态。没有新增回测、训练、修改T1+1.5门槛、启用T2、调整模型或设置个人风险预算。

要声称预测更准，仍需同一市场/周期/成交与成本条件、未参与选择模型的时间外数据、完整股票与不可成交记录。先建立公平可核验比较，再决定是否能称超越。


## 2026-12-02 开源方法核查

本轮先改行情校验。12 月 1 日的已发布快照研究池有 1,200 只，原有 572 只通过单股校验。深市同批 617 只可比，616 只的开盘价精确重复 11 月 27 日。27 只原可判断股票暂停后，本批可判断数为 545。原行情快照保存在 Git 历史。

按交易所抽取 18 只核对独立报价。腾讯、东方财富和新浪在近 20 个完成交易日共 360 个股票日的四价一致。12 只深市样本的原站开盘价与三家不同，6 只沪市对照一致。覆盖与价格一致性只衡量行情质量。供应方的长期稳定性、历史公司行为和调整尺度仍需在接入前核验。

- 来源与口径依次参照 [OpenBB 标准取数接口](https://github.com/openbq-org/OpenBB/blob/develop/openbb_platform/core/openbb_core/provider/abstract/fetcher.py)、[daily_stock_analysis 数据源健康检查](https://github.com/ZhuLinsen/daily_stock_analysis/blob/main/data_provider/base.py)、[a-stock-data 腾讯日线口径](https://github.com/simonlin1212/a-stock-data/blob/main/SKILL.md) 和 [ValueCell 按交易所换源](https://github.com/ValueCell-ai/valuecell/blob/main/python/valuecell/adapters/assets/manager.py)。ValueCell 是对“ValveCell”的推测匹配。现在先核查同一来源跨股票的开盘值，再按样本做独立渠道的原价对照。原输出的历史尺度与备用源分别保存。
- 证据与失败规则参考 [financial-services 成交前证据和反证](https://github.com/anthropics/financial-services/blob/main/plugins/vertical-plugins/equity-research/skills/thesis-tracker/SKILL.md)、[AI Berkshire 多源数据差异](https://github.com/xbtlin/ai-berkshire/blob/1a4a447271560531f504eac997b8674b2766ae8a/tools/financial_rigor.py#L180)、[UZI-Skill 交易条件](https://github.com/wbh604/UZI-Skill/blob/1306528f989987a79547d550f206ad93e48c5772/skills/deep-analysis/scripts/lib/daily_screen/execution.py#L20)、[Serenity 原始证据分级](https://github.com/olaxbt/serenity-skill/blob/7b50aa77b4bf2eb648fc14a49b02f012a3cd5615/reasoning/references/evidence-ladder.md#L7) 和 [OpenAlice 记录来源及时间](https://github.com/TraderAlice/OpenAlice/blob/master/src/core/provenance-store.ts#L139-L173)。个股资料继续区分价格、公告和风险依据。此次核查记录已放入数据复核页，独立源对价失败保留为待核验。历史逐时点的公告与可成交性仍需对应的数据。
- 历史验证参考 [AI-Trader 的交易约束](https://github.com/HKUDS/AI-Trader/blob/c8b24a00b106279ec17f434421b8978e0b5e341d/agent_tools/tool_trade.py#L377) 和 [Vibe-Trading 的回测凭证](https://github.com/HKUDS/Vibe-Trading/blob/main/agent/backtest/run_card.py#L168-L283)。冻结产物哈希、五日时间边界和 6,944 条同组开发样本及 50,858 条扩展开发样本已经实际复算。九个配对误差差值复现，原报告的不确定性区间均跨零。最终时间外测试未打开。真实可执行的比较仍需历史名单、入出场成交约束、费用基准和组合回撤。
- 交易前风险参考 [Vibe-Trading 的 options-payoff](https://github.com/HKUDS/Vibe-Trading/blob/main/agent/src/skills/options-payoff/SKILL.md)。费用计算接入 A 股一次买入卖出的回本价、扣费后盈亏和跳空卖出情景，依赖用户填入的实际股数和费率。

[18 股跨渠道核对](https://github.com/460728888-alt/allen-prototype/actions/runs/46780739768) · [1,200 股原批次回放](https://github.com/460728888-alt/allen-prototype/actions/runs/46781377965) · [冻结预测独立复算](https://github.com/460728888-alt/allen-prototype/actions/runs/46781107377)
