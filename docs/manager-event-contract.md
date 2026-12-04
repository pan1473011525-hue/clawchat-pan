# ClawChat r13 第 1 步 · 后端数据契约摘要

群内审批条使用群待办接口。跨群收件箱使用总管待办接口。消息胶囊和历史刻度共用同一个 `event` 对象。本页的群名、编号和文案均为虚构示例。

## 待办类型—允许动作映射表

| `kind` | 出现条件 | `allowedActions` | 操作效果 |
|---|---|---|---|
| `needs_you` 待拍板 | 2B 台账中仍为 `open` 的 `needs_you` 决定 | 活跃群的群主可 `resolve`、`snooze`。总管跨群入口仅有读权时只返回 `snooze` | `resolve` 要求老板明确选择 `allow` 或 `deny`，按动作写入台账。`snooze` 只推迟提醒，结案仍须等到实际拍板。 |
| `recovery` 中断待核对 | 中断任务的进程 `lost`、原件 `unverifiable`，或送达 `unknown`、`partial`。同一次恢复的多个问题合并为一条 | `jump`、`prefill`、`acknowledge` | 跳到来源群、把建议放入输入框、或标记本条已知悉。已知悉只隐藏本条提醒，仍保留中断事实、原件状态和送达记录。 |
| `step` 步骤卡点 | 当前步骤为 `partial`、`blocked`，或仍在草拟、排队、执行、待验收且最后记录超过 30 分钟 | `jump`、`prefill`、`snooze`、`dismiss` | 跳转、预填、推迟或忽略当前卡点。新的卡点仍可出现。 |

`jump` 与 `prefill` 是本地界面动作。`roomId`、可选 `workId` 用于定位，`suggestedReply` 用作可编辑草稿。发送消息仍由用户单独触发。恢复卡没有启动、重做或重发入口。待拍板卡没有 `dismiss` 入口。

### 一张待办卡

```json
{
  "id": "93db32b1fcfe7fa72bc18cc4ac68010f33a33059cb44aa879fcb15858b143cc1",
  "kind": "needs_you",
  "roomId": "sample-room",
  "roomName": "样本编辑室",
  "workId": "sample-proof",
  "workVersion": 2,
  "authorityRevision": 3,
  "title": "核对样稿",
  "why": "是否批准本事项的「外发」？",
  "suggestedReply": "请先保留「外发」的限制。",
  "allowedActions": ["resolve", "snooze"],
  "options": ["allow", "deny"],
  "recommended": "deny",
  "snoozedUntil": null,
  "at": 1750000000000
}
```

`id` 是不透明的卡片标识。所有卡均包含上述 15 个字段。非决策卡的 `options` 为 `[]`，`recommended` 为 `null`。未绑定事项的独立步骤或直接取件恢复返回 `workId: null`、`workVersion: null`、`authorityRevision: 0`。`at` 与 `snoozedUntil` 采用 Unix 毫秒。旧记录不能确定来源时间时 `at` 为 `0`，界面可省略时间。列表按 `at` 从新到旧排列。

### 读取、操作与并发

| 请求 | 用途 |
|---|---|
| `GET /api/rooms/:roomId/todos` | 群内审批条和群提示点。只返回群公开事项和群步骤。 |
| `GET /api/manager-bot/todos` | 已授权群的全局收件箱。可加 `?roomId=…` 限定单群。 |
| `GET /api/manager-bot?view=chat` | 总管聊天视图附 `todos`。既有 `suggestions` 保留简版格式。 |
| `POST /api/rooms/:roomId/todos/:id/:action` | 在群内操作当前公开卡。 |
| `POST /api/manager-bot/todos/:id/:action` | 在总管收件箱操作。请求体另带 `roomId`。 |

两个待办 GET 均返回 `{ "todos": [...] }`，支持 `includeSnoozed=1`。群主在群内可读取、操作本群公开拍板和群步骤，包括手工建立的步骤。总管关闭、群从未授权或撤销 `read` 时，仍保留这些卡。同一事项按每条记录的实际来源筛选。若私聊先发起拍板、群里在同一次待决期间也明确提出，群内卡使用公开来源。标题以能核实的群内内容为准。只有总管来源的决定、步骤和恢复记录随撤权隐藏。归档群可查看群内待办，写入返回 `409`。

跨群收件箱每次按该群当前 `read` 授权读取，定向读写未授权群返回 `403`，全局汇总省略该群。群公开条件为 `w.shared || w.scope === "public"`。桌面总管还可读取当前桌面绑定的私有事项。无步骤的旧取件恢复只在能唯一确定来源群和本人绑定时展示。

POST 使用 `Content-Type: application/json` 和 `X-ClawChat: 1`。把卡片原值 `workVersion` 作为 `expectedVersion`，并同时回传 `authorityRevision`。未绑定事项时显式传 `expectedVersion: null`。有效写动作如下。

| `:action` | 额外 JSON 字段 | 写入结果 |
|---|---|---|
| `resolve` | `decision: "allow"` 或 `"deny"` | 本机群主可直接拍板当前可见的公开决定。总管跨群入口另需 `assign`。决定来源记为 `inbox`，只有授权修订号递增。 |
| `snooze` | `snoozedUntil`，未来的整数毫秒时间戳 | 按作用域、卡片标识、事项版本、授权修订写入独立侧表。到期、改版或授权修订变化后，仍待处理的卡重新出现。 |
| `dismiss` | 无 | 在当前作用域隐藏此版本的步骤提醒。 |
| `acknowledge` | 无 | 在当前作用域记为已知悉恢复异常。 |

例如总管收件箱批准本版外发，请求体为 `{"roomId":"sample-room","expectedVersion":2,"authorityRevision":3,"decision":"allow"}`。成功响应为 `{"ok":true,"workVersion":2,"authorityRevision":4}`。授权操作只记决定，不代发文件。其余三种写入均保留事项版本、授权修订和步骤计划修订，不打断在跑步骤。

缺少版本、动作不适用或延期时间无效返回 `400`。请求头不符或总管跨群授权不足返回 `403`。可访问群内的卡找不到、已处理、版本过时或超出该入口范围时统一返回 `409`。双端同时拍板只有第一笔成功。收到 `409` 时重新读取列表，由用户根据现行卡片决定。审批落盘后发出 `manager-bot` 通知，并同步广播 `{type:"task-plan",roomId,revision}`。监听方可立即重读简报和许可，已有步骤调度可据此重新核对等待中的任务。稍后提醒、忽略、知悉和失败的审批均不发出这条步骤广播。

## 消息事件与历史刻度

`GET /api/rooms/:id/messages?conv=g` 返回群消息。`conv=d:<成员>` 限定该会话。全量、`limit`、`before`、`around` 分页及返回的 `imageGroups` 均附 `event`，响应顶层附 `eventRevision`。旧客户端省略 `conv` 时继续按既有规则读取本地消息，新群视图应显式传 `conv=g`。库内旧 JSONL 无须迁移。

```json
{"kind":"review_changes","label":"驳回修改","tone":"warning","summary":"图二页码与目录不符。","workId":"sample-proof","workVersion":2,"superseded":true,"statusOnly":false,"keyNode":true}
```

| `kind` | 中文 `label` | `tone` |
|---|---|---|
| `dispatch_plan` | 派单·筹备 | `dispatch` |
| `dispatch_make` | 派单·制作 | `dispatch` |
| `dispatch_review` | 派单·审校 | `dispatch` |
| `verify` | 核实事实 | `info` |
| `draft_retry` | 补交正文 | `info` |
| `owner_decision` | 老板拍板 | `decision` |
| `discussion` | 探讨 | `muted` |
| `delivery` | 交付结果 | `delivery` |
| `review_pass` | 审核通过 | `success` |
| `review_changes` | 驳回修改 | `warning` |
| `review_insufficient` | 审校证据不足 | `warning` |
| `needs_input` | 缺材料 | `warning` |
| `failed` | 执行失败 | `danger` |

`label` 随语言切换，筛选和配色分别使用 `kind`、`tone`。`workId` 和 `workVersion` 仅关联可见的公开事项，不能确认关联时均为 `null`。`superseded` 表示步骤作废或对应旧版，可用于旧版置灰。`statusOnly` 表示显式状态留痕。除 `discussion` 和仅留痕消息外，事件均为 `keyNode`，旧版节点也保留其原始类型。

公开正文不足 160 个 Unicode 字符时 `summary` 为 `null`。长消息优先显示本版结构化原因，其次为已核验文件的文件名，再次为明确的结论行。缺少依据时该字段为 `null`。孤立的自报审核通过不能生成绿色标记，长消息使用依据不足提示。普通发言与成员之间的私信不从措辞猜测拍板或审校结论。

群投影按编号关联可见事项及其步骤、公开决定和回执，单条消息的关联查找为 O(1)。群内发言、群原生决定和回执、手工步骤派单及回执均可独立于总管授权显示。手工步骤同样使用 `managerTaskId` 传输，服务端通过原派单的 `taskStepId` 和步骤来源识别。归档联合群保留有公开依据的历史关键节点。

撤销总管 `read` 后，群里原有的公开消息正文继续可读。总管派单、总管来源的步骤回执及其派生记录移除总管关联、结构化回执和摘要，退出关键节点。群来源与总管来源即使属于同一事项，也分别判定。总管私聊的来源序号不会匹配到群内同号消息。

### 增量历史

`GET /api/rooms/:id/messages?history=1&conv=g` 返回 `{entries,keyNodes,eventRevision,resetKeyNodes,resetHistory,through}`。`entries` 沿用原有本机用户发言刻度。`keyNodes` 含该会话的全部关键节点，每项为 `{seq,ts,event}`，包含成员交付、审校及归档联机群的对端公开节点。`through` 是本次扫描到的会话消息编号，空历史初始为 `-1`。

下一次把上次的 `through` 和 `eventRevision` 作为 `after`、`eventRevision` 传回。两者应和 `roomId`、`conv` 一起缓存。

| 响应 | 客户端处理 |
|---|---|
| `resetKeyNodes: false` | 按 `seq` 追加新 `entries` 与新 `keyNodes`，保存新游标。 |
| `resetKeyNodes: true`、`resetHistory: false` | 用返回的全部节点替换原 `keyNodes`，追加本次新增的用户发言。适用于旧节点改版、审校落账、授权或语言变化。 |
| `resetHistory: true` | 消息编号已重新开始。用响应替换两组刻度和游标。 |

## 成员偏好

派单启动时按本群可见设置、当前成员、任务角色和产出类型选取偏好。署名、命名和未分类通用规则默认保留。目视审校按待核对的图像选取视觉要求，即使审校报告以文字交付。同一成员成功获得可续聊会话后，用会话编号、偏好键和修改时间记录已注入的条目。换成员、重置会话、修改偏好或进入独立 `draft-retry`、`question` 回合时，重新选择相关设置。注入只出现在成员提示内，明确本轮老板指令优先，执行及外发仍遵守本版授权。

## 第 3 步的界面读取

群行与群内审批条读取群自身的待办。工作台始终读取总管跨群投影。两处计数分别计算。普通探讨没有事件签。专题按主类型筛选整段群聊，右侧原有历史刻度继续只使用本机用户发言。

- 带 `eventIndex=1` 的会话历史读取额外返回本次扫描的可显示消息数 `visibleCount` 和未进入关键节点的修饰记录 `extraEvents`。收到 `resetKeyNodes` 或 `resetHistory` 时重建索引与计数。每个会话各自维护游标。选择专题时用同一消息入口的 `conv` 和 `eventSeqs` 分批取回正文，每批最多 80 条，过滤丢失消息与其他会话，保留同组图片。
- 审批写入仍走原卡的版本和授权修订。成功后只读 `GET /api/rooms/:roomId/todos/:id/draft` 或 `GET /api/manager-bot/todos/:id/draft`，回传 `expectedVersion` 和写入后返回的 `authorityRevision`。跨群入口另传 `roomId`。只在该公开事项、版本及外发决定仍有效时返回 `{draft}`，其他决定或过期返回空草稿，权限不足返回 403。点击承接链接时再次核验群入口。读取本身不会填写、发送或唤醒模型。
- 总管设置改变可见权限时，`manager-bot` 广播带 `accessChanged: true`。界面立即舍弃原有投影和迟到的请求，再按群主与总管的各自入口重读。实时消息与消息分页使用同一会话投影。
