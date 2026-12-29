# 小狐娘在 ZCode Desktop 中怎样工作

**界面与 ZCode 界面同层，编排与 ZCode 执行器同层。** 桌面只有一个应用入口。小狐娘的主对话、记忆、事项、提醒和队列由同一个后台服务维护。点开项目、重载页面、重新点桌面快捷方式，都能继续同一份工作。

```text
ZCode Desktop
├─ renderer   原生侧栏「小狐娘」 → 主内容区、右栏、可选 PET
│                    ↕ 沙箱 MessagePort
├─ preload    验证嵌入页，转发有限的操作、通知和导航
│                    ↕ IPC
├─ main       窗口生命周期、系统对话框、通知、临时附件、隔离网页
│                    ↕ utilityProcess 消息
└─ host
   ├─ Galama 服务 ── BunnyService、事项、记忆、审批、计时与 SQLite
   │      ├─ 管家模型 → 规划、追问、汇总和独立复核
   │      ├─ 任务队列 → ZCode CLI → 工作副本、检查、交付
   │      ├─ 临时文件读取 → PDF 文字线程或 .NET Office 读取器
   │      └─ 文字操作 → MiniSkydive 文字双工 → UI Automation 或隔离网页
   │            ↕ 专用 MessagePort
   └─ ZCode Window Host ── 侧栏项目、任务、模型、插件、技能及本人私聊
```

## 为什么运行时共用一层，还要单独保留一个服务进程

ZCode 4.0 复用主窗口，Window Host 的生命周期随窗口变化。小狐娘还要在用户浏览其他项目和停留托盘期间接收进度、提醒和定时唤醒。由桌面主进程管理一个共享的 [Galama Host](../desktop/host/index.mjs)，可以让计时器、数据库写入和队列只启动一次。模型调用、数据库和任务编排均在后台执行。

[主进程](../desktop/main/index.mjs)只处理需要 Electron 的操作，负责连接后台、临时草稿和图片、系统文件对话框、通知及网页实例。后台异常退出时限次重启。运行中工作标为中断，等待用户处理。不会自动重放已付费请求。关闭整个 ZCode 后停止跟进。

[窗口侧适配](../desktop/window/index.mjs)复用 ZCode 的项目、远端文件、技能和已有机器人服务。主进程建立通道后，项目服务直接与 Galama Host 交换数据。界面不能用这个通道调用任意 ZCode 服务。工作模型由同包的 [ZCode CLI](../desktop/host/zcode.mjs)执行，使用独立的短期配置、日志和目录。没有往普通 ZCode 会话发送规划文本的路径。

## 主对话和左侧任务

- 通常由管家模型和单独的 CLI 进程处理请求。只有明确操作左侧项目或选择内置浏览器、原生工具时，才使用[原生任务适配](../desktop/window/sessions.mjs)。[自然语言路由](../desktop/host/session-request.mjs)把用户本次指令转成待核对的目标和内容。项目目录、任务列表和原对话正文留在本机匹配，重名或指代不清时提供选择。
- [任务跟进](../desktop/host/sessions.mjs)绑定窗口、来源、原任务和本轮命令。排队、分支、归档、项目变更、发消息和中断均重新校验。结束跟进不向 ZCode 发送停止指令。跨重启仅凭对应回执重新观察，不能用最近一条消息代替结果。状态未知时提示核对，避免重复执行。原任务已有人跟进时按当前对话、任务来源和回合回到对应卡片。
- [原任务交互](../desktop/window/interactions.mjs)将会话、来源命令、回合、工具调用、请求内容和模式绑定到一次选择，轮询只传请求摘要和类型。本机用户可在任务卡上回答选择题、允许一次或拒绝。卡片在展示与提交时分别读取当前请求，同时提交会被拦截。一次性操作要求工具参数与请求完全一致，不能附带权限规则、输入改写或模式切换。
- [原生选项](../desktop/renderer/review.js)直接挂载在小狐娘所在的 ZCode 主视图中。预加载层只把本机任务引用交给受信任的顶层页面。项目授权、模式选择、计划和插件确认沿用 ZCode 的实时状态、交互控件和确认流程。窗口服务与原生面板共用[请求匹配函数](../desktop/window/pending.mjs)。无行号的表单必须有可唯一匹配的工具调用或同一次本机执行，核对后只开放原生控件。模型、私聊和 PET 不能代替用户回答。系统提权与网页登录由各自界面处理。
- [插件](../desktop/window/extensions.mjs)依项目枚举，变更前核对来源、版本与当前状态，调用已有的项目级开关再回读。MCP 交给原生工具和审批流程。
- [模型登记](../desktop/window/provider.mjs)通过 ZCode 自己的提供商事务添加模型，已有同名配置会停止新增。密钥只在调用时从运行环境读取，登记操作另行确认。

## 工作副本的读写

每次执行都创建一个短名称的独占目录。目录中有空的配置标记、私有的 CLI 配置和工作副本。这样 ZCode 在查找项目配置时无需向上读取其他项目。给工具使用的绝对路径只指向副本。对话和文件列表保留相对路径。

[ZCode 执行器](../desktop/host/zcode.mjs)为随包 Node 启用[文件权限限制](https://nodejs.org/download/docs/latest-v24.x/api/permissions.html)。可读取本轮目录和 CLI 代码，可写入本轮私有配置与日志。只有修改任务另外允许写入本轮副本。缺少权限时不会改用宽松模式重试。宿主按实际改动验收，另行处理用户批准的写回。该机制用于限制误操作，不能替代操作系统沙箱。

## 组装和依赖边界

| 源码 | 归档中的位置 | 负责的工作 |
| --- | --- | --- |
| [ui](../desktop/ui) | `out/renderer/galama/index.html` 和 `art/` | Dots 风格对话、活动、文件、自定义、迷你界面 |
| [preload](../desktop/preload/index.cjs) | `out/preload/index.cjs` | 限定主文档和当前挂载的沙箱 iframe，建立端口 |
| [main](../desktop/main) | `out/main/galama.mjs` | 生命周期、IPC 和设备界面 |
| [诊断](../desktop/main/diagnostics.mjs) | `out/main/galama-check.mjs` | 仅在 `--win7-check` 下离线检查 |
| [host](../desktop/host) | `out/host/galama.mjs` | 唯一的管家运行时，管理数据库、模型、后台任务与本机执行 |
| [PDF](../desktop/host/galama-pdf.mjs) | `out/host/galama-pdf.mjs` | 按需启动的独立线程，提取选定 PDF 的文字层 |
| [window](../desktop/window) | `out/host/galama-window.mjs` | ZCode Window Host 内的服务适配 |
| [shared](../desktop/shared) | `out/galama/shared-*.mjs` 等构建产物 | 数据协议、标签和参数校验 |

[构建脚本](../scripts/desktop.py)锁定基础 EXE、ASAR、CLI、模型配置和搜索工具。它在新目录中组装完整应用，保留基础版本。[集成脚本](../scripts/bridge.py)通过固定锚点接入桌面导航、主视图、预加载、主进程和 Window Host。ZCode 升级时，任何目标或摘要变化都要求重新核对。服务和界面源码均保存在本仓库。

[运行时构建](../scripts/runtime.mjs)按层输出 ESM。[检查脚本](../scripts/check.mjs)在打包前遍历导入图，验证 UI 只依赖视图和共享标签、主进程不加载管家逻辑、Window Host 适配不直接读文件或启动子进程、管家不导入 Electron。同时检查所有运行脚本都能从实际入口到达。页面使用 `sandbox="allow-scripts"`、脚本摘要和独立消息端口。模型密钥不会注入页面。

## 移植了哪些 Bunny 代码

基准为 [MiniMax Code 0.8.5 的 local-runtime-v2](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service)。[清单](../desktop/vendor/minimax/core/sources.json)记录 30 个上游 TypeScript 文件的原路径和 SHA-256。[生成脚本](../scripts/core.mjs)校验源码并提取实际执行的类和函数。保留原件和 MIT 许可，生成结果可以逐字对比。

| 能力 | 直接采用的上游实现 | Galama 负责的部分 |
| --- | --- | --- |
| 主对话与权限 | `BunnyService` 的会话串行化、视图、授权、模型搭配与任务模型选择 | [运行时适配](../desktop/host/runtime.mjs)提供主对话、偏好与模型配置。清空上下文只建立本地历史分界 |
| 事项与排队 | `BunnyWorklineService`、`AssignmentQueue` | [事项](../desktop/host/worklines.mjs)和[队列](../desktop/host/queue.mjs)适配 SQLite、目录互斥和机器并发上限。附件由宿主按 ID 校验 |
| 进度与上下文 | `activityFromMessage`、`renderTaskDelta`、`renderContextDelta`、简报摘录、表情校验 | [进度](../desktop/host/activity.mjs)读取本轮 CLI 的执行记录。[变化摘要](../desktop/host/state.mjs)随成功回复提交 |
| 对话工具 | 历史搜索、原文分段读取、附件 ID、首用提示、记忆整理触发、反馈时间窗口和状态分类 | [对话](../desktop/host/conversation.mjs)、[原件](../desktop/host/assets.mjs)、[整理](../desktop/host/upkeep.mjs)和[诊断](../desktop/host/feedback.mjs)负责范围、额度和持久化 |
| 长期记忆 | [对话搜索片段](../desktop/vendor/minimax/recall-core.ts)、[工作状态片段](../desktop/vendor/minimax/memory-ledger.ts) | [本地召回](../desktop/host/recall.mjs)按对话和事项检索。[记忆](../desktop/host/memory.mjs)核对原话、纠错、过期和遗忘 |
| 复核与返工 | [完成条件](../desktop/vendor/minimax/done-checks.ts)、[复核级别](../desktop/vendor/minimax/review-tier.ts)、判定状态迁移、判定门槛和重试预算 | [判定](../desktop/host/verdict.mjs)绑定执行轮次和证据。[返工](../desktop/host/rework.mjs)回读原文、保留失败诊断并执行复验 |
| 定时工作 | 事项标签、计划转换、Cron 规则校验和次数上限 | [本机调度](../desktop/host/schedule.mjs)使用 Croner 计算下一次时刻。[跟进](../desktop/host/follow.mjs)管理提醒、计划及文件变化 |

本项目使用 ZCode 的执行器、权限范围和 Windows 本机数据目录。保留这些边界后，MiniMax 整套服务、账号系统、桌面程序、插件市场和遥测均无需安装。两边的数据库和插件接口不直接兼容。

## 双工操作与本机实况

[MiniSkydive 文字运行时](../desktop/vendor/miniskydive/runtime.py)接收新目标、暂停输入、终止旧任务并检测循环。[宿主适配](../desktop/host/duplex.mjs)将这些操作映射到 Promise、取消信号和当前任务的执行状态。普通构建直接把[生成的 JavaScript](../desktop/vendor/miniskydive/runtime.js)打进 Host，无需安装 Python、语音模型、屏幕共享服务或独立代理。

1. **确认范围。** 同时只允许一个交互式电脑任务。确认卡绑定用户原话和唯一网站或窗口。指定标题采用完整匹配，无法唯一定位时停止。手动方式等用户指向目标，再在小狐娘里确认进程名与标题。确认前不会采集窗口画面。
2. **逐步执行。** [控制策略](../desktop/host/control-policy.mjs)从用户文字提取明确的输入值、字段、先后顺序、选择项和次数限制。模型只能选本次观察中的编号。[动作循环](../desktop/host/computer.mjs)在执行前重新校验，回读后才记录结果。网页正文和控件标签不能增加权限。站内搜索只把用户要求的原词填进单一的 GET 搜索框，校验后访问同源搜索地址。
3. **随时改口。** 旧模型请求可以取消，迟来的结果会被丢弃。已经派出的本地动作先回读，改口不会重放该动作。无法核实就停下。暂停不会自动继续。恢复和改口都重新观察同一个窗口或站点，保留已核实的历史，共享 12 步和 10 分钟上限。停止关闭会话和取帧通道，不回滚已经生效的操作。
4. **显示画面。** [Windows 助手](../desktop/native/Control.cs)通过 `PrintWindow(PW_CLIENTONLY)` 读取确认窗口的客户区。取帧线程与命令回执分开，慢窗口只会占住一个请求。绘制范围按实际内容处理高 DPI 留白，用 UIA 控件的物理边界和原始客户区计算相对位置。隐藏、窗口身份变化或空白帧都不会回退到桌面截图。[网页](../desktop/main/web-page.mjs)使用没有登录状态的离屏 WebContentsView。不可见的 BaseWindow 提供原生绘制尺寸，不接收焦点或出现在任务栏。通过页面检查后才允许取帧。站点脚本、第三方资源和表单提交均被阻断。
5. **隔离画面。** [预览通道](../desktop/host/previews.mjs)在每次取帧前后核对当前对话、任务和本次预览标识。只读网页可并行，当前对话优先显示交互任务。[内嵌页](../desktop/ui/video.js)一次请求一帧，按需解码 JPEG，以无声视频轨显示，播放不可用时直接显示同一画布。上限约每秒 10 次，静止网页只传变化帧。窗口和网页共用一个本地箭头。坐标只随实况帧返回，在显示时按实际画幅定位，和动作选项、模型请求及文字回执分开。网页查找读取文本范围，不创建选区，不为可见目标滚动居中。预览按原比例完整显示，只有用户点放大按钮才会放大。收起、切页、隐藏或结束后停用预览。画面不会进入模型请求、普通 ZCode 会话、PET 或 SQLite。操作员使用控件及 DOM 的文字观察，不拥有任意坐标、键盘、脚本或全局桌面权限。

同一任务的并发预览共用一次采集。来源再次确认画面未变后，慢窗口可以补取最后一帧，已同步的窗口只收到未变更标记。缓存只留在进程内，空闲约 1.2 秒或关闭预览来源后释放。原生窗口比较缩放后的像素、尺寸和指针，三者均不变时跳过 JPEG 编码。连续静止或暂停后约每秒 2 次，恢复或发出动作时立即刷新。

静止网页恢复绘制时，Electron 有时只发出空帧。此时从同一隔离视口读取首帧。导航、关闭或空闲停用会使旧请求失效。页内查找按文字所在的矩形逐层滚动局部区域并回查命中，无需选中文字。没有新的像素变化时也能单独更新指针位置。

[内置浏览器实况](../desktop/main/native-browser.mjs)与隔离网页走不同路径。选定项目并确认后，原生 Browser Use 任务按 ZCode 自己的权限运行。主进程只接收同一窗口、同一新任务创建的本机标签，核对网址和导航变化，采集当前视口。不会遍历或接管个人浏览器标签。画面只在本机短时显示。原生工具自身用到的页面数据由 ZCode 交给任务模型处理。

## 启动、调度和数据生命周期

- 构建时生成 44 像素侧栏图及六张高 372 像素的透明图，原图留在源码中。页面先绑定交互和更新事件，按需读取形象。首次状态读取失败会自动重试一次，再失败提供手动重新连接。重连不重发消息。
- 对话重置只更新所属对话的上下文版本。共享记忆更正仍会更新全局版本。生成摘要、记录记忆和接受迟到的回复都核对相关版本。
- 到期提醒和任务准入不等待文件检查。每次只运行一轮文件扫描，接收结果前复查任务版本。停止和退出会取消正在等待的远端读取。
- 发送回执仅移除同一份待发附件。后台文本任务待答时保留原输入，用户确认接手后移交新任务。成功和归档时清理该任务的输入副本。旧版本已清除的输入无法追溯恢复。

## 从一条请求到一份交付

1. [对话层](../desktop/host/turns.mjs)从当前对话和事项构造上下文。引用旧交付时按文件 ID 取证。同名文件有歧义时先让用户选择版本。自动记忆必须能在本次原话中定位。更正和遗忘会废弃旧摘要，避免迟到的模型回复写回过期偏好。
2. [派发层](../desktop/host/dispatch.mjs)校验计划中的事项、项目、依赖和审批。新工作和用户可见回复在同一事务里提交。手动固定的事项与范围优先。修改范围会停止被移出项目的相关工作。
3. [协调器](../desktop/host/coordinator.mjs)只在前序工作完成后启动依赖项。失败会阻塞后续交付，补充答案或换任务接手时会重新连接依赖。主对话有独立位置。相同本地项目的不同事项可在独立副本并行，嵌套目录、构建、远端读取及本机控件有额外互斥规则。
4. [交接证据](../desktop/host/evidence.mjs)按任务和文件分配可用上下文，回读原件并标明截断。[执行器](../desktop/host/execute.mjs)按类型调用 ZCode、文档生成器、网页或本机控件。在把多项工作汇总成文档或文字后进行独立复核，再次比对来源摘要和任务版本。未通过的交付不作为成功证据。模型给出只读报告所据的文件行号和直接摘录的值。后台在通过复核前把这些值与指定行和实际交付逐字比对，保存引用位置和摘要。主对话的逐项汇报也核对直接摘录的值。
5. [检查](../desktop/host/build.mjs)允许 JavaScript 语法检查、项目已有的 Node 原生测试或 C# 类库编译。测试和返工需要确认。对于已批准复查的本地只读报告，返工只允许重新读取和复核。运行测试、远端资料、缺少证据、向用户提问或复核中断均不触发只读报告的自动重试。模型不能自己指定终端命令。复核连接中断时，证据可重建的首轮本地任务支持单独复核。写回始终需要在本机逐文件确认。
6. [界面](../desktop/ui/reading.js)只确认前台实际显示过的回复。宿主同时校验对话、消息和任务修订号。翻阅旧消息、收起窗口或显示 PET 都不会清空屏幕外的未读。

## 数据和运行限制

- [存储](../desktop/host/store.mjs)使用 SQLite WAL。从旧格式升级前会创建数据库快照。0.6.0 升级到格式 4，手动[备份和恢复](../desktop/host/checkpoints.mjs)保留对话数据与经核对的交付内容，不回滚用量，不重放已批准请求。未发送草稿只在进程内保存。
- [附件暂存](../desktop/main/attachments.mjs)按消息和单个文件分别编号，移除一项不会混淆同名文件。Office 读取器使用 [WindowsBase](../desktop/native/Office.cs) 解析正文。PDF 读取器限时、限制堆内存、逐页读取，接收文件字节和空环境。模型只能收到提取后的文本。用户另行开启保留附件后，可凭当前对话、事项和具体标识再次读取发送的内容。普通任务需要的文本可能随任务保留。
- [后台接续](../desktop/host/continuity.mjs)只保留已成功完成、符合记忆偏好和作用域要求的单任务 CLI 数据库，压缩副本总预算 64 MiB。续发时检查同一工作区、任务模型、执行方式和文件基线。暂停的文件工作还会比对尚未发布的草稿和原文件。记忆关闭、重置、输入变化或权限范围变化时不会默默恢复旧会话。
- [文件适配](../desktop/host/files.mjs)过滤链接、隐藏目录、常见凭证名和生成物。模型使用本地文本副本，写回需比对原件基线、备份与回读。工作副本、Node 权限和模板化编译无法提供完整的系统级隔离。
- [远程项目](../desktop/window/project-services.mjs)只从 ZCode 已在线的文件服务取快照。交付留在本机。远程主机上不会自动安装组件、重连、构建或写回。
- [私聊接入](../desktop/window/direct.mjs)依赖 ZCode 已有的机器人身份校验。用户须在电脑上启动和确认配对。可选的[结果回传](../desktop/host/remote.mjs)限定原发起者、新请求和有效连接，不能在私聊批准本机操作。
- [电脑操作](../desktop/host/computer.mjs)限于用户明确选定的窗口及允许的动作。隔离网页不共享个人登录状态。原生浏览器任务的数据和权限由 ZCode 管理。没有语音、系统悬浮窗、RDP 接管或任意鼠标键盘操作。
