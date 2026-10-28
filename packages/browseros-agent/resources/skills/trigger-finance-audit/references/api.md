# 服务接口与脚本参数

服务已随智能体自动启动，地址固定为 `http://127.0.0.1:27084`。脚本校验入参后直接提交一次业务请求，不请求 `/health`，不管理服务进程，不轮询或自动重试。脚本必须运行在能访问该地址的本地环境；远程执行环境的 `127.0.0.1` 不会指向用户电脑。

## HTTP 路由

请求方法为 POST，`Content-Type: application/json`，UTF-8 编码。脚本依据 `scenario` 选择端点，移除 `scenario` 后发送业务字段。

| scenario | 端点 | 请求体字段 |
|---|---|---|
| `finance` | `/finance-agent/run` | account、password、unit_name（可选） |
| `finance_single` | `/finance-agent/single/run` | account、password、cert_no、unit_name（可选） |
| `travel` | `/finance-agent/travel/run` | account、password、unit_name（可选） |
| `travel_single` | `/finance-agent/travel/single/run` | account、password、cert_no、unit_name（可选） |
| `lastpay` | `/finance-agent/lastpay/run` | account、password、unit_name（可选） |
| `budget` | `/api/v1/projects/collect` | account、password |

接口沿用原技能约定。会计处批量处理范围仍由服务的单据类型白名单决定；按单号入口的待办/已办搜索范围也由服务决定，不能据此承诺支持已办。取数后的绑定审核由服务处理，无需另行调用审核接口。

## 字段约束

- `account`、`password`：非空字符串。账号去除两端空白；密码校验非空后按原值发送，不裁剪有效空格。
- `cert_no`：按单号入口必填，非空字符串，一次一条；兼容 JSON 字段 `certNo`，但不能同时传两种字段。请求体统一为 `cert_no`。
- `unit_name`：非预算场景可选；支持省略、null 或字符串。
- 预算处账号最长 128 个字符，不接收单位或单号。
- 拒绝其他字段，尤其不允许向批量入口传单号。

## 脚本入口

命令行任选一种：

```text
python <技能路径>/scripts/trigger.py --scenario travel_single --account USER --password PASS --cert-no 000123
python <技能路径>/scripts/trigger.py --json <作为一个参数传递的完整JSON>
python <技能路径>/scripts/trigger.py <作为一个参数传递的完整JSON>
```

没有命令行参数时读取 stdin JSON。JSON 输入最多 1 MiB。`--unit-name` 兼容 `--unit_name`；`--cert-no` 兼容 `--cert_no`、`--certNo`。参数模式不支持 null，需传 null 时使用 JSON 或 Python 字典。参数错误返回结构化 `invalid_input`，不回显原始参数。`--help` 只显示用法，不发请求。

Python 调用入口为 `run(payload)`，返回字典，不打印、不重试：

```python
import importlib.util

spec = importlib.util.spec_from_file_location("finance_trigger", script_path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
result = module.run(payload)
```

`script_path` 使用技能脚本的实际绝对路径；`payload` 使用已准备的参数字典。`scenario` 只参与脚本路由，不能作为 HTTP 请求体字段发送。

## 受理结果

HTTP 200 或 202，且响应包含 `success: true` 和非空字符串 `request_id`，才判定为已受理。返回服务原有 JSON，例如：

```json
{"success":true,"request_id":"实际请求编号","processed":0,"results":[],"message":"请求已受理，已进入后台处理队列"}
```

| 状态 | 含义 |
|---|---|
| `invalid_input` | 本地参数校验失败或服务返回 HTTP 422，未受理 |
| `busy` | HTTP 409，同账号有未完成任务；可附 active_request_id、active_scenario |
| `service_not_ready` | HTTP 503，服务未受理 |
| `service_unavailable` | 连接被拒绝，未提交 |
| `submission_unconfirmed` | 提交超时、连接中断、响应格式异常或其他 HTTP 错误；可能已受理，不自动重发 |
| `local_error` | 输入读取或本地调用失败 |

脚本不使用系统代理、不跟随重定向。业务请求超时 20 秒，工具预留至少 30 秒。脚本不支持 `--check`、`--serve`、`--ensure-service`、`--startup-timeout`；智能体无需做健康检查或启动服务。
