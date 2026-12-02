# A 股 GitHub 入场规则同口径对照

2026 年 12 月 2 日。

用冻结的 2025 年 32 股开发样本。原有 6,944 个股票日，68 个缺少本次长窗口要求的完整日线，共同对照样本为 6,876 个股票日、233 个交易日。六条外部入场规则按所引用的源码实现。收盘后产生信号，次日开盘入场，第五个交易日收盘退出，双边各计 15 个基点，同一天的样本先等权，不同交易日再等权。 [完整运行](https://github.com/460728888-alt/allen-prototype/actions/runs/46784059716) · [本次执行的代码](https://github.com/460728888-alt/allen-prototype/blob/94202adb8cd2389d4f6a92456cbf3e664b0f04d5/scripts/compare-ashare-github.py)

| 入场规则 | 可评价股票日 | 有信号的交易日 | 未扣费上涨比例 | 扣费后为正比例 | 扣费后五日均值 | 五日曾低于入场价至少 5% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [本站四条件](https://github.com/460728888-alt/allen-prototype/blob/62146b5ea42050c41c731c803f76f4d0eff5079c/scripts/audit-frozen-study.py#L47-L69) | 588 | 177 | 53.40% | 51.70% | 0.81% | 16.84% |
| [ai-stock 20日动量](https://github.com/zenzenzense520-bit/ai-stock/blob/1c58f248076f68ae726bfeb4166a23d6bc674e60/src/ai_stock/strategy.py#L24-L29) | 3,229 | 233 | 52.15% | 49.09% | 0.59% | 19.57% |
| [QTrade 深回撤缩量](https://github.com/moyang11111/qtrade/blob/b8cf00efb11abfcc71a8d23b519b9b46994809a9/src/qtrade/strategy/rule/pullback_20d.py#L26-L60) | 11 | 10 | 36.36% | 36.36% | -0.82% | 54.55% |
| [短线回测 S01 放量突破](https://github.com/Leq2468/a-stock-short-term-backtest/blob/d15d162f34cfda77c77b491bd520e7aa740620bb/backtest_engine_v2.py#L192-L195) | 242 | 121 | 43.80% | 40.91% | -0.15% | 29.34% |
| [短线回测 S03 缩量回踩](https://github.com/Leq2468/a-stock-short-term-backtest/blob/d15d162f34cfda77c77b491bd520e7aa740620bb/backtest_engine_v2.py#L200-L205) | 417 | 146 | 54.44% | 52.28% | 0.54% | 13.19% |
| [jefxff/quant 20/60日均线](https://github.com/jefxff/quant/blob/95d84070e28636a369b266f07583e7d6bba28416/src/quant/strategy/dual_ma.py#L38-L64) | 4,088 | 233 | 53.20% | 49.78% | 0.58% | 19.47% |
| [t1-stock-lab 5日动量前十](https://github.com/HanYang544/t1-stock-lab/blob/518739dc923e8accd225da18afaecc8e28f0dcdc/src/t1lab/real_backtest.py#L36-L93) | 2,154 | 233 | 53.20% | 49.26% | 0.67% | 23.03% |

本站在本次共同样本中有 588 个信号，未扣费上涨比例 53.40%；上次 53.28% 对应原 6,944 个可评价样本上的 595 个信号。共同样本内，本站五日扣费后均值为 +0.81%，第一季度为 −0.39%。相对同日全部可用样本的均值差为 0.47 个百分点，用连续十个交易日分块重抽样估计的 95% 区间为 -0.26 个百分点 至 1.23 个百分点。有足够共同日期的外部规则，相对本站的配对收益差区间均跨零。QTrade 只有 11 个样本，缺少稳定比较所需覆盖。 [原四条件对照](https://github.com/460728888-alt/allen-prototype/actions/runs/46781996733)

## 策略取舍

- **缩量回踩先作为候选。** S03 要求靠近 MA10 或 MA20、收阳、单日成交量低于五日均量的 90%，且 MA20 向上。其样本的上涨比例和跌破风险指标更好，扣费收益均值较低。115 个共同信号日期的扣费收益差约 −0.67 个百分点，探索区间 −1.37 至 +0.11 个百分点。建议未来检验该确认条件能否改善同日风险，同时记录它减少了多少信号。 [S03 入场源码](https://github.com/Leq2468/a-stock-short-term-backtest/blob/d15d162f34cfda77c77b491bd520e7aa740620bb/backtest_engine_v2.py#L200-L205)
- **放量突破和深回撤继续保留对照。** S01 在本次五日窗口扣费后均值为 −0.15%，曾比入场价低至少 5% 的比例为 29.34%。QTrade 的 15% 至 40% 深回撤配合缩量在当前样本触发稀少，其原策略默认持有 20 个交易日。两者各自的完整执行和持仓组合需用另一次实验比较。 [S01 入场源码](https://github.com/Leq2468/a-stock-short-term-backtest/blob/d15d162f34cfda77c77b491bd520e7aa740620bb/backtest_engine_v2.py#L192-L195) · [QTrade 原定义](https://github.com/moyang11111/qtrade/blob/b8cf00efb11abfcc71a8d23b519b9b46994809a9/src/qtrade/strategy/rule/pullback_20d.py#L26-L60)
- **防止把未来混入可见信号。** 借鉴 jefxff 的未来价格扰动测试，本次把信号日之后的行情改为三倍，再重新计算之前的信号，92 次检查全部相同。五日动量在查看未来结果前就排好前十。原始 2,330 个入围中有 176 个未进入结果评价，保留计数。短线项目的引擎用完整日线产生入场条件后按当日收盘价成交，其收益不适合直接作为本站五日基准。 [防前视测试](https://github.com/jefxff/quant/blob/95d84070e28636a369b266f07583e7d6bba28416/tests/test_backtest_no_lookahead.py#L60-L93) · [当天收盘成交逻辑](https://github.com/Leq2468/a-stock-short-term-backtest/blob/d15d162f34cfda77c77b491bd520e7aa740620bb/backtest_engine_v2.py#L425-L459)
- **完整模型参考 Qlib。** A 股基准按时间拆分数据，分别报告信号排序和扣费超额组合收益。其公开 LightGBM 的 9.01% 是另一时期另一组合的年化超额收益。后续时间分组应剔除收益落到下一段的训练标签，成交模拟应按证券和实际交易日使用价格限制。 [原基准配置](https://github.com/microsoft/qlib/blob/54355232463878d2eebb91fe0ee5fa7fa1f5976c/examples/benchmarks/LightGBM/workflow_config_lightgbm_Alpha158.yaml#L4-L56) · [指标提取](https://github.com/microsoft/qlib/blob/54355232463878d2eebb91fe0ee5fa7fa1f5976c/examples/run_all_model.py#L144-L180)
- **形态先核验顺序，数据失败显式标注。** stock-radar 高旗形用窗口最高最低比判断，最高发生在最低之前也可满足其比值条件。它的风险脚本异常时返回空列表。保留“先上涨，再回调或整理”的日期顺序，风险检查异常单独标记。 [高旗形源码](https://github.com/AkatQuas/stock-radar/blob/99781433f4897acdf186cbbb923a095bae78b9c5/stock_radar/strategy/high_tight_flag.py#L35-L58) · [风险检查源码](https://github.com/AkatQuas/stock-radar/blob/99781433f4897acdf186cbbb923a095bae78b9c5/stock_radar/strategy/run_risk.py#L40-L70)

样本是后来下载的历史行情，固定 32 股名单存在幸存者偏差。五日结果互有重叠。涨跌停、停牌、容量、组合资金和实际成交仍待检验。结论保留在研究分支，最终留样继续封存。
