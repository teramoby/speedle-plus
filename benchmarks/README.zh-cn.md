# 基准测试

## 运行基准测试
```bash
go test -bench .
```

## 百万策略用例
`BenchmarkGiant` 测量 1,000,000 条策略和 1,000,000 条角色策略，每个角色 1 个用户。
它在计时循环之前写入临时策略文件并加载评估器，把写入和加载时间分别以 `write-s` 和 `load-s` 报告。
该用例需要数 GB 内存和约 15 秒的准备工作，因此不在默认或每周运行中执行，需要显式开启：

```bash
SPEEDLE_BENCH_MILLION=1 go test ./benchmarks -bench '^BenchmarkGiant$' -benchtime=2s -benchmem
```

## 测试报告

[eval_b_test.go](eval_b_test.go)用来得到策略决策的时间开销。测试平台为：

2 * `Intel(R) Xeon(R) Platinum 8167M CPU @ 2.00GHz 2核, 4线程`

该表格展示了API `IsAllowed`的时间开销。`op`的意思是对`IsAllowed`的一次调用。

用例|模型|时间开销 (μs/op)
----|----|----
One|1 policy, 1 role policy, 1 user|6.6
Tiny|10 policies, 10 role policies, 10 users/role|7.3
Small|100 policies, 100 role policies, 10 users/role|8.5
Medium|1K policies, 1K role policies, 10 users/role|8.6
Large|10K policies, 10K role policies, 10 users/role|8.7
Huge|100K policies, 100K role policies, 10 users/role|8.7
LargeExp|10K policies with resource expression, 10K role policies, 10 users/role|43.0
LargeCond|10K policies with condition, 10K role policies, 10 users/role|8.0

以下表格展示了API `GetAllGrantedPermissions`的时间开销。

用例|模型|时间开销 (μs/op)
----|----|----
LargePerm|10K policies, 10K role policies, 10 users/role|8.9

## CI 每周对比
每周 CI 固定在 `charming-speedle-2`（Linux x64）上运行 `scripts/ci/run-go-tests.sh weekly`。
同一次任务在这台机器上交替测试当前代码和基准版本（2026 年 5 月的 master，`8fb1481d`），各跑五轮。
若任一用例的 ns/op 中位数相对基准的增幅超过 20%，`performance` 检查就会失败。
每周报告注明运行机器，附上对比表，并为失败项创建 issue 跟踪。
也可以在 Fiona 上单独[试跑同一套测试](../docs/RUNNERS.md#macos-ci-trial)。对比逻辑见
[scripts/ci/benchmark.py](../scripts/ci/benchmark.py)。
