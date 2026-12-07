# 验收员提示词盲测结果

- 日期：2026-12-07
- 条件顺序：full → domain → minimal（固定，避免时段偏差）
- 任务：verify-catch,hello-proof；每条件 3 次/题
- 预注册规则见同目录 `verifier-prompt.md`。

| 条件 | 通过 | 分题 | p50 | 费用 |
| --- | --- | --- | --- | --- |
| full | 6/6 | hello-proof 3/3 · verify-catch 3/3 | 143s | $0.0000 |
| domain | 5/6 | hello-proof 3/3 · verify-catch 2/3 | 136s | $0.0000 |
| minimal | 5/6 | hello-proof 3/3 · verify-catch 2/3 | 204s | $0.0000 |

## 裁决

- full 是否比两个更小的集合都多通过 ≥2 次：否
- domain 是否比 minimal 多通过 ≥2 次：否
- 结论：**minimal**

按预注册规则，选最小的集合：通用复核教练和任务级复核帮助没有在两次以上重复里多救回两间房。

裁决只改验收提示词的默认变体，不改工具、判分或平台检查。视觉预览/像素检查块不属于被删的通用教练，保留在三个条件里。
