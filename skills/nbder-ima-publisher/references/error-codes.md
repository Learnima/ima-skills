# IMA Publisher 错误码字典

> 从 ima.copilot 项目的 `analysis/error-codes.md` 提取，2026-08-07

## 快速查找

| 错误码 | 名称 | 含义 | 处理建议 |
|--------|------|------|---------|
| 0 | Success | 成功 | - |
| 3 | RequestInvalid | 请求无效 | 检查 session_id 是否有效；检查字段名是否为 snake_case |
| 41 | LoginExpired | 登录过期 | 在 IMA 客户端重新登录 |
| 999 | RetUnknown | 未知错误 | 重试 |
| 1000 | BadRequest | 请求参数错误 | 检查请求体字段名和格式 |
| 1301 | FrequencyLimit | 频率限制 | 降低请求频率 |
| 20001 | ErrSessionExpireOrNotExist | 会话过期或不存在 | 重新计算 BKN；检查 token 是否匹配 |
| 102002 | CopilotQuotaExhausted | Copilot 配额耗尽 | 等待配额恢复或升级 |
| 600001 | TokenExpired | Token 已过期 | 运行 `auto-refresh-cookie.cjs --apply` 或重新登录 |

## 详细说明

### TokenExpired（600001）

**特征**：HTTP 200 但 SSE 流为空（0 个事件），需要检查 `Trpc-Func-Ret` 头才能发现。

**解决**：
```bash
# 在 ima.copilot 项目中运行
node auto-refresh-cookie.cjs --apply
```

### LoginExpired（41）

**特征**：HTTP 401，响应头 `Trpc-Func-Ret: 41`

**解决**：在 IMA 客户端重新登录

### 并发限流（Code: 3）

**特征**：HTTP 200，SSE 只有 2 个事件（COMPLETED + CLOSE），`Msg: "提问太快啦，晚点再来问问ima吧"`

**原因**：IMA 服务器限制每个账号同时只能有 1 个进行中的 QA 请求（账号级别，与 session 无关）。

**解决**：等待上一个请求完成后再发送

### ErrSessionExpireOrNotExist（20001）

**特征**：HTTP 401，BKN 与 token 不匹配

**解决**：重新计算 BKN（BKN = hash(IMA-TOKEN)）

## 完整错误码列表

完整 118 个错误码详见 ima.copilot 项目的 `analysis/error-codes.md`。
