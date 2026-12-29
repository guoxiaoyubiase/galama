# Galama 0.8.0 验收与复测

开发机为 Windows 11 专业版 x64（NT 10.0.26300）。整包使用 Electron 44.2.0、Chromium 152.0.7977.76 和 Node 24.20.0。目标系统是 Windows 7 SP1 x64，尚未在该系统上运行验收。兼容性检查的范围见下文。

测试分别覆盖源模块、打包后的 ZCode Desktop、真实的 `gpt-6-luna` 请求和随包的 ZCode CLI。桌面端使用独立的临时用户目录。交付、写回、接手和失败修复只使用测试项目。截图来自合成任务。时钟推进、远端文件服务和故障注入在下表单独标明。

## 0.8.0 验收记录

- 273 项 Node 测试全部通过，另有 4 项文档测试、.NET 3.5 和 4.x 的 Office 解析与文件回读、0.3.0 数据库升级与重启、9 项整包自检。升级保留旧数据，角色动画默认开启，空闲漫步默认关闭。ASAR、18 个二进制文件的目标导入、整包 ZIP 的 CRC 和 SHA-256 已核对。
- 离线用同一套绘制代码和打包后的原画，给 6 种造型各采样 1,440 帧。混合待机、单眼眨眼、摸头、打盹、欢呼、拖动、落地与全身迈步。检查 75%、100%、135% 三种尺寸的窗口轮廓。8,640 帧中，透明度达到 96/255 的像素没有触碰画布边缘或超出采样裁剪区。这个检查用合成时间，不代表设备的实测帧率。
- 在桌面 PET 固定每种造型，保持同一个图像来源，检查 620 毫秒内画布像素持续变化。测试包含不点击摸头、右键点播、实际等待空闲漫步、悬停和输入中断、拖放位置、安静模式、模拟系统减少动态效果、透明处点击穿透及软件绘制。主界面、侧栏、应用内迷你界面和桌面 PET 共用角色动画设置。在 100%、125%、150%、175% 四档缩放下，用气泡和右键菜单打开 7 项待核对任务，原草稿保留。显示比例使用 Electron 的缩放参数，未验证实体双屏。
- 用离线页面模拟只提供原画的宿主，运行正式播放器。连续切换 60 次，每张图只从宿主读取一次，保留同一个画布。隐藏再显示 10 次，隐藏期间和关闭动画后都没有继续绘制。模拟画布上下文丢失和恢复，能先显示静态原画再恢复动画。
- 最小化主界面后，从桌面 PET 向真实的 `gpt-6-luna` 发送一道加法题和一次性浇花提醒。核对完成动作、引用和草稿同步、倒计时与主界面待办，普通 ZCode 会话没有新增消息。分别在桌面 PET 和临时停止条下验证整屏实况、暂停与紧急停止，停止后没有继续执行。只操作独立测试窗口。
- 本版仍能看到 ZCode 底包已有的 `zcode:settings-changed` 监听器数量警告，未调高上限或过滤诊断。

## 0.7.0 验收记录

- 267 项 Node 回归、4 项文档验证、.NET 3.5 和 4.x 的 Office 与 UIA 实测、0.3.0 迁移后重启、真实 CLI 对本机测试端点的三个推理等级、自检 9 项、ASAR 和 ZIP 完整性、18 个二进制文件的针对性静态检查均通过。
- 在打包后的桌面端开启桌面 PET，再最小化 ZCode。核对透明窗体、最前显示、三种尺寸、主题、右键菜单、可选惯性和打字时的系统窗口区域。Win32 检查透明空白处不占用点击区域，形象、编辑框和控件可点。窗口拖动使用合成鼠标样本，显示器负坐标、上下排列、混合缩放、旋转、拔出和重接使用模拟拓扑。没有实体双屏结论。
- 桌面 PET 用 Electron 分别按 100%、125%、150%、175% 启动。准备 7 项待确认任务和 1 个十分钟后到期的提醒，优先显示待处理数。从气泡或菜单回到主会话能核对全部 7 项，原草稿保留。125% 下曾发生放大形象后按钮点不到和惯性滑动改变宽度，现按渲染视图约束点击区域，并固定滑动开始时的宽高。Win32 区域测试覆盖形象、笔、铃铛、待处理气泡、输入框和发送键。
- 真实 6-luna 处理桌宠发来的文字和一次性浇花提醒。主界面引用和草稿与桌宠同步，能从桌宠撤掉引用。倒计时、待办列表和主对话的提醒管理对应同一任务。操作中可切换到另一条对话，用桌宠交还，再点进度气泡返回原对话。关闭桌宠时整屏任务仍有临时停止条。退出时检查没有新增普通 ZCode 会话记录。
- 单独打开两个 WinForms 进程，完整核对程序、窗口和许可。真实 6-luna 按 A → B → A 执行，先填写 A 的标题，暂停后核对 B 仍为空，继续后填写 B 的标题并返回 A 点击预览。全程三条回执。2560 × 1600 屏幕得到 1600 × 1000 无声实况。另行检查光标、隐藏窗口和停止。整屏场景关闭截图存档。
- 已执行两步时中断真实模型请求，改为勾选、取消勾选、选中、填写新目标、滚动、选列表项并预览。实测曾遇到取消勾选被带上多余文本，本机拒绝执行。现按本轮许可的选项约束模型输出，无写入选项时只接受空值，保留本机二次校验。复测共核实 9 步，旧字段只填写一次。
- 传递单行状态时，先核对两个应用，再确认原文，目标程序独立验证回读。确认后更改原文、确认期间手动填入内容、预先已有内容、同前缀两条文字都未发生写入。结果、进度和桌宠均不含复制的完整原文。
- 使用公开 Python 文档，核对隔离标签页保留、手动查找、桌面和手机宽度切换、选取文字、重新批准同页任务和最终关闭。实际网页暂停期间可切换尺寸和检索，交还后按新要求搜索。旧标签授权与旧引文不会用于新一轮。离线测试打开自行生成的 HTML，验证页面脚本与外部资源受限，拖选引文只改草稿。测试在多个比例下反复切换尺寸并检查实际帧。
- 复核未集成 Galama 的相同 ZCode 底包时，同样可见 `zcode:settings-changed` 的 MaxListenersExceededWarning。保留诊断，没有调大监听上限来隐藏提示。

## 0.6.1 历史记录

- 242 项 Node 测试通过，无跳过。另有 9 项桌面自检和 18 个二进制文件的目标导入检查。已核对 ASAR 资源摘要和整包 ZIP 的 CRC。还验证了 4 项文档检查、.NET 3.5 和 4 的 Office 回读及 0.3.0 数据库升级与重启。覆盖首步前空记录、缺失回执、旧版中断、目标窗口被换、过期审批、重复交接和重置后到达的编辑事件。
- 实际 ZCode CLI 和 gpt-6-luna 先在隔离的项目副本里写入第一份文件。分别在写入期间暂停、关闭宿主、通过任务操作交接、在会话中交接、重启后用文字要求从草稿继续。每次都核对未发布草稿、两个输出文件和独立复核结果，并确认原项目没有出现输出文件。会话交接还验证了用户补充的末行和单次审批。
- 单独用正在执行时的 SQLite 一致快照模拟进程失联，不走关闭时的保存逻辑。恢复后先显示中断，草稿可读，未自动重新执行。故障注入和正常退出分别测试，没有做物理断电实验。
- 打包版连接独立的 WinForms 测试窗。完成切换标签和填写标题后完全退出再重开。分别测试点击「从下一步继续」和输入「请从刚才中断的电脑操作继续，只做原来剩下的步骤」。两种方式都只得到一张任务确认卡，核对剩余两步的名称、内容和目标窗口。再次选择原窗口后只填写内容并点击一次预览。旧记录可以打开接续任务，接续任务也可返回原记录。由测试窗独立核对结果，共四条回执。普通项目会话和消息数均为零。另测等待迟到的状态行和下一页按钮，八步操作中途暂停并修改目标。
- 两轮原生选择题从不同入口发起，每轮都结束并恢复跟进，再从主对话回答。核对同一原生会话、两条输入、两次正确回报和未发送草稿。没有在恢复跟进时重新提交问题。另在临时项目的原生浏览器任务中从小狐娘拒绝授权，确认测试网页没有收到访问，未发草稿仍在。紧急停止另测了隔离浏览器在执行站内搜索前收到 Escape 后不再搜索。
- 隔离浏览器访问公开 Python 文档。在小狐娘主对话用一个请求从目录进入 math、返回目录、进入 zipfile。只生成一张确认卡，两页引文均可展开并逐页命中，ZCode 项目会话和消息计数均为零。其余四组验证在已回读的地址续做、对照两个标签、前进后退与定位、站内搜索和查找。实测时修正了把“分别引用”的“别”识别成禁止返回的问题。
- 另用最终整包验证网页操作暂停、文字改口、实际站内搜索，以及两个测试项目汇总生成 Excel、重开快捷方式保留输入、PET 与主页面共用会话、后台异常退出后恢复连接。仅核对此类后台任务，ZCode 项目会话和消息数量没有增加。

## 0.6.0 历史记录

- 完整单元测试 223 项、文档检查 4 项、桌面启动自检 9 项、18 个二进制的目标导入检查和 ZIP 完整性校验均通过。实际运行 .NET Framework 3.5 和 4.x 测试，覆盖 Word、Excel、演示文稿提取和 WinForms 控件。PDF 另测空件、无效输入、页序和页数限制。旧版数据库升级先备份，再验证重启。构建中遇到一次 Windows 资源写入错误 110，现使用临时副本并限次重试。
- 真实 `gpt-6-luna` 和 ZCode CLI 跑通 11 个独立场景，涵盖记忆、遗忘、否定意图、Excel 交付、后台并行响应、文件跟进、在副本修改 README 相关材料、复核及返工。该组使用 11 次管家请求，其他专项和 CLI 用量单独计。
- 额外测试覆盖两项目合并交付、工作副本中途暂停、重开后复验草稿和原文件、相同任务的 CLI 会话接续、原生任务排队与分支、明确停止某一轮、从小狐娘回答一次普通选项题。原生任务只在空白测试配置创建。`--question-follow` 先从小狐娘发出一轮，在任务目录重复跟进并选择答案，再从 ZCode 左侧任务发起一轮，由小狐娘接手回答。核对两轮结果和未发送草稿。ZCode 有一个会话、两条输入和一次来自 Galama 的建任务请求。
- 合成的同名 CSV 在重启后按各自标识回读。发送失败的任务可找回未清除的输入，移除其中一份后禁止按原组合重发。将三份现场生成的 DOCX、XLSX、PDF 在界面预览后交给模型，157 + 382 + 84 得到 623。原 PDF 和 Office 文件字节不进模型。图片重启回读曾在开发版实测，最终包没有重复上传图片。
- 插件市场、项目启停与 MCP 单次批准在临时配置验证。内置浏览器打开本机临时页面，只有可信点击才会生成页面回执。等待第二步许可时，候选版的实时画面帧计数从 49 增至 126。最终整包验证主对话、活动和待处理的项目、操作和参数一致，收起原生面板保留输入，拒绝后测试站点未收到访问。隔离网页另测同站搜索、切换标签、滚动、引用、手机宽度、停止与无自动缩放。验证单个原生窗口时使用独立的 WinForms 测试应用。
- 首次使用和带历史记录的界面在不同临时配置运行。检查有无密钥时的设置入口、模型用量、诊断摘要、资料栏和草稿。反馈测试只查看本机摘要，不创建公开问题。原生待办在重新显示主对话时刷新，点击前会重新读取本轮状态。测试覆盖重复读取合并，以及审批完成后旧按钮不再跳转。
- 从单独解压的源码按锁文件安装依赖，重新跑完检查和单元测试。复用同一份校验过的 ZCode 基础包重新组装，主程序、应用归档和构建清单与本机测试包一致。
- 一次连续运行在创建测试项目后等不到「关联项目」。测试改为等主视图、操作栏和宽布局右栏就绪，只有旧页面已卸载时才重新打开未提交的菜单。未增加任何写入重试。

## 0.5.2 历史记录

0.5.2 的 147 项单元测试、4 项文档测试、9 项启动自检和 18 个二进制文件的静态导入检查通过。整包 ZIP 逐项校验通过。构建产物的 6 张形象 PNG 与侧栏图共 1,154,685 字节，原始素材共 12,083,439 字节。这里比较的是 PNG 文件大小，未测启动耗时或内存峰值。

6 组通过的在线整包测试在用量页共记录 33 次 `gpt-6-luna` 调用，覆盖原生窗口及浏览器的执行和停止、两项目并行读取与 Excel 交付、PET 回复、网页跳转和引用。每组核对 ZCode 项目会话与消息计数，均未新增。双项目组第一次运行在首次导航截图时超时，换全新配置按原参数复跑通过。模型专项和 CLI 本地接收器测试没有计入这 33 次。

- 单元测试覆盖并列操作、记事本写入时改口、对话间重置、文件跟进延迟与取消、附件接手和清理、先后抵达的两次附件操作、头像失败重试、预览共享和降频。另用两路请求观看同一个真实 WinForms 窗口，核对窗口移动后的指针和落后一路的补帧。未同时运行两个 ZCode 主窗口。
- `node test/desktop.startup.mjs` 需要开发机安装 Edge。使用独立离线上下文加载构建产物，模拟首次读取状态或头像失败，核对自动重连、手动重连、同一姿态重试及草稿保留。
- `node test/coordinator.live.mjs --live --case=attachment` 在真实模型请求期间重置另一个对话。用合成文本附件启动只读检查，让 ZCode 提问，重启后台，回答问题并确认接手，核对文件事实、补充的区域及任务输入清理。
- `node test/zcode.accept.mjs --live --direct-window --policy` 在原有 7 步基础上增加「下一页」。该按钮只在「预览」被点击后启用。最终还会从 WinForms 进程独立读取字段、选项状态和两次点击。

## 0.5.1 的双工与视频测试

- 默认预览保留整幅画面。检查操作前没有虚构位置、操作后箭头对准真实目标、收起或画面不可用时清除指针。分别验证双击不改变画幅、按钮手动放大，以及文字查找无选区、可见元素不重新居中。演示录像只记录默认视图，另做手动缩放测试。

- 用同一个 WinForms 程序运行 .NET 3.5 和 4.x 测试。把独立进程创建的窗口作为目标，拒绝同名、部分标题、取消授权和过期控件。比较输入前后的 JPEG 字节并回读原控件。隐藏窗口后检查只返回无画面状态，恢复后重新取帧。让目标进程故意停顿 3 秒，验证超时、恢复、停止和单个未完成请求的上限。
- 打包版在主对话调用真实 `gpt-6-luna`。切换到「详情」并填写标题后发文字暂停。改口后勾选、取消勾选、选中方向、填写内容并点击预览。独立读取测试进程的字段、选择状态和点击次数，确认 7 步真实生效，原目标不再执行。
- 让 `@browser-use` 在 Python 官网从 Flask 改搜 Django。先核对站内搜索的输入值、同站 GET 地址和搜索结果，再定位 Results 并核实原文。另测 Python 文档跳转、页内链接与只读浏览。检查多帧内容随操作变化，浏览器销毁后旧标识无法取帧。
- 在 ZCode 页面核对视频轨有效、音轨为零、画面非空、放大、还原、收起、窄布局、跳转页面后重连、结束时停止轨道并擦除画布。收起实况不影响文字控制。验证模型请求、对话快照和任务记录不包含画面。普通 ZCode 的七张业务表行数不变。
- 复核 MiniSkydive 的文字替换、暂停、终止事件，逐项比较 3,280 条循环检测序列。原始版本、编译器和 SHA-256 见[清单](../desktop/vendor/miniskydive/sources.json)。本地有该版本上游源码时可执行 `python test/computer-use/skydive.py <MiniSkydive源码目录>`。安装 Transcrypt 3.9.5 后可用 `python scripts/skydive.py` 检查生成结果。常规构建只校验和打包已签入的版本。

## 其他验收记录

下表保留历次版本的专项测试。本次增量检查见文首，历次在线专项不代表每次发版都重跑全部付费场景。

| 范围 | 检查内容 |
| --- | --- |
| 构建 | 核对上游 TypeScript、生成结果、77 个运行时源文件的引用关系和 6 张形象。检查 UI、主进程、后台、Window Host 的导入边界 |
| 本机回归 | 132 项通过。包括 20 项排队、目录冲突、取消、审批、重复派发、跨事项隔离、过期证据、定时去重、记忆和写回冲突 |
| 升级 | 从 0.3.0 源码创建包含两段历史、记忆、文件、提醒和未完成工作的临时数据库，核对升级、备份和再次启动 |
| 桌面及恢复 | 已运行任务期间再次用快捷方式进入，保留窗口、后台进程和草稿。页面重载仍用同一进程。主动终止测试用后台后恢复连接与项目服务 |
| 普通 ZCode 数据 | 各次桌面验收比较 `session`、`message`、`session_input`、`session_entry`、`tasks`、`projects` 和 `session_creation_commands`，前后行数相同。核对顶层窗口未增加、旧插件未挂载 |
| 交互 | 左侧「小狐娘」、宽窄布局、右栏、形象选择、PET、未读跳转、621 条历史分页、附件和同名交付。图片识别调用真实模型，检查 SQLite 没有留存图片原始字节 |
| 项目和技能 | 通过 ZCode 原生项目服务选取首个目录，再关联第二个目录。核对固定事项、选择项目约定、调用项目里的 `SKILL.md`、重置上下文后保留关联 |
| 独立对话 | 11 项在线检查通过。涵盖聊天、偏好、重启、表格、否定要求、跟进、后台运行时继续聊天、独立复核、授权写回和遗忘 |
| 记忆和引用 | 纠正偏好后重启，检索较早的原话，隔离私密和无关对话，过期约束自动清理。生成两份同名文件，重启后区分新旧版本，歧义时先让用户选 |
| 事项、交接与交付 | 双项目各自读取真实 README，等待前序结果后生成 Excel，核对完整名称、语言、编号与来源。还验证了并行文字报告、跨项目交接、缺少条件时追问、用户回答后接手、复核断线后单独补审 |
| 返工 | 在临时项目制造失败的 Node 测试，让 ZCode 根据报错修正副本并复验。另用真实文本构建日志验证一次触发和交付，不自动改动原项目 |
| 定时与跟进 | 8 项多轮提醒与查询、3 项持续跟进。通过测试时钟跨重启推进 Cron、时区、改期、次数和定期报告。真实改动文件后核对新值、来源和短时合并。无变化时不发起模型请求 |
| Windows 控件 | .NET 3.5 和 4.x 均在自有测试窗体通过控件回读、失效和受保护输入测试。在线执行切换标签、填写两处文字、点击预览并观察变化。另有 4 项 Office 文件检查 |
| 公开网页 | 隔离浏览器阅读 Python 文档。在线从标准库目录进入 math 文档，按要求再次定位 `floor(x)`，逐字核对原文。检索任务需收到真实搜索事件和 HTTPS 引用 |
| 模型 | 桌面设置中切换三组预设。管家与任务都实际使用 `gpt-6-luna`。另由本地测试接收器确认真实 CLI 发出的 low、medium、high 参数，这一项不调用模型 |
| 整包 | `Check.cmd` 对应的 9 项离线检查。校验 ASAR 及解包文件、Electron 内嵌摘要、18 个二进制文件的针对性静态检查和 ZIP 完整性 |

## 验收中发现的问题

- 同一个网址的点击和引用曾被拆成两项确认。现在把针对同一次访问的操作合并，让隔离浏览器同时给出原文和操作记录。
- 模型曾读到正文就提前结束。后台保留原始要求，核对可识别的指定目标、点击次数及本机回读。缺少回读时只重新判断一次，不重放已执行的动作。仍无法核实时交回用户。
- 并行汇报曾缺少 ZCode 执行方的依据。现在汇总与复核可读取已通过验收的项目名、实际进程退出码和调用次数，单有文字自述不能充当执行凭据。
- 一次双项目验收中，执行器没有定位到副本中已有的文件。本机接收器确认 ZCode 的 `Read.file_path` 要求绝对路径。后台现在传入当前副本根目录和本步点名、已存在的文件路径。回报中仍使用相对路径。
- 加入绝对路径后，一次远程项目测试的随机任务编号被误判为卡号。临时目录现在使用较短的编号，测试覆盖触发误报的原编号，并验证凭证和卡号仍会被拦截。
- 执行器曾写错长路径，把测试文件放到相邻目录。现在后台给出已知的目标路径并限制文件读写。测试运行两个进程，检查只读模式下的副本、原件与相邻路径拒绝写入，修改模式下只有副本和本轮日志能写入。原件和相邻目录都在临时测试区。
- 检索多份文件时，曾因只保留前三份材料漏掉答案。现在优先复核点名的实际读入文件，在原有 45,000 字符总预算内最多比对 12 份。未读文件和已改动文件不能充当原文。
- 出现过表格中名称正确、活动栏却只显示简称的情况。0.4.1 对只读报告和汇总文字增加了逐项核对。测试让真实 ZCode 读取项目，再故意截短第一轮报告里的名称并改错编号，核对审批次数、重新读取、独立复验和原件不变。另有离线用例验证授权不足、复核断线、原文改变、等待答复和次数耗尽时不自动重试。
- 汇总表曾缩短组件名。现在小表格的逐行摘录会比对完整单元格，独立复核还会检查来源。测试刻意缩短名称、篡改编号、漏掉主体和混用不同项目的版本。
- 旧版引用和同名文件容易混淆。现在按交付 ID 和内容摘要回读。复核前后重新校验证据，来源变更或丢失时停止。
- 页面切换曾让屏幕外消息提前变成已读。现在按实际进入视口的消息及任务版本确认，打开 PET 或切换右栏不会一次清空全部未读。

## 复测步骤

先按 [README](../README.md) 构建。以下 PowerShell 命令均从 Galama 仓库根目录运行。使用独立的开发机或空闲桌面。测试目录与用户已有资料分开，桌面测试可能显示窗口。`GALAMA_TEST_DIR` 可指向一个空的临时目录，供复查生成文件和截图。

```powershell
npm.cmd run check
npm.cmd test
python test/computer-use/documents.py -v
node test/office.mjs
node test/desktop.startup.mjs
node test/interaction.mjs
node test/computer-use/native.mjs
node test/computer-use/selection.mjs
node test/computer-use/controls.mjs
node test/computer-use/desktop.mjs --transfer
node test/computer-use/desktop.mjs --frames
node test/computer-use/window.mjs
$env:GALAMA_TEST_RUNTIME = (Resolve-Path 'dist\ZCode-4.0.0-win7.1-Galama-0.8.0-x64').Path
node test/provider.mjs
npm.cmd run test:animation
node test/zcode.accept.mjs --wide --shortcut --desktop-pet --pet-motion --software
node test/zcode.accept.mjs --wide --shortcut --desktop-pet --pet-motion --pet-auto --scale=1.25
foreach ($scale in 1, 1.25, 1.5, 1.75) {
  node test/zcode.accept.mjs --wide --shortcut --desktop-pet --pet-decisions "--scale=$scale"
}
node test/zcode.accept.mjs --wide --shortcut --local-html
node test/zcode.accept.mjs --catalog --onboarding --register --feedback --portrait --wide --shortcut
node test/zcode.accept.mjs --catalog --extensions --toggle --wide --shortcut
node test/zcode.accept.mjs --history --materials --native --policy --pairing --catalog --chief --pet --portrait --recovery --wide --shortcut
& (Join-Path $env:GALAMA_TEST_RUNTIME 'Check.cmd')
```

从 Git 克隆仓库且能访问 `v0.3.0` 标签时，可用干净的旧版源码测试迁移。也可以直接给出已有的旧版源码路径。

```powershell
git worktree add --detach ..\galama-03 v0.3.0
node test/upgrade.mjs ..\galama-03
```

用独立 Electron 44 运行 `electron.exe test/computer-use/local.mjs`。添加 `--repeat --force-device-scale-factor=1.5` 可重复切换宽度。使用 `--frames` 的整屏测试会在内存检查实际屏幕的帧尺寸和鼠标位置，请提前收起私人信息，不会向模型发送画面。

### 在线验收

以下命令会消耗 OpenAI API 额度。先配置环境变量 `OPENAI_API_KEY`。需要 `gpt-6-luna`、Responses 和联网搜索权限。桌面测试应逐项运行，避免焦点冲突。模型输出有随机性，公开网页也可能更改。不要将这些测试指向个人项目或正在使用的数据库。

```powershell
node test/independent.live.mjs --live
node test/turns.live.mjs --live
node test/follow.live.mjs --live
node test/memory.live.mjs --live
node test/upkeep.live.mjs --live
node test/conversation.live.mjs --live --text-assets
node test/reference.live.mjs --live
node test/coordinator.live.mjs --live --case=all
foreach ($scenario in 'pause','takeover','takeover-chat','shutdown','resume-chat','attachment','verdict','remote','handoff','cross','reports','reread') {
    node test/coordinator.live.mjs --live "--case=$scenario"
    if ($LASTEXITCODE) { throw "Failed $scenario" }
}
node test/computer-use/window.mjs --live
node test/computer-use/window.mjs --live --steer
node test/computer-use/resume.mjs --live
node test/computer-use/desktop.mjs --live
node test/zcode.accept.mjs --live --wide --shortcut --desktop-pet --pet-plans --pet-motion --scale=1.5
node test/zcode.accept.mjs --live --wide --shortcut --screen-stop
node test/zcode.accept.mjs --live --wide --shortcut --screen-stop --rescue
node test/zcode.accept.mjs --live --wide --shortcut --screen-route --other-space
node test/zcode.accept.mjs --live --wide --shortcut --screen-route --transfer
node test/zcode.accept.mjs --live --wide --shortcut --web-desk
node test/zcode.accept.mjs --live --wide --shortcut --duplex --manual-web
node test/zcode.accept.mjs --live --direct-window --window-resume --policy --wide --shortcut
node test/zcode.accept.mjs --live --direct-window --window-resume --resume-chat --policy --wide --shortcut
node test/zcode.accept.mjs --live --direct-window --policy
node test/zcode.accept.mjs --live --duplex --policy
node test/zcode.accept.mjs --live --direct-window --stream-stop --policy
node test/zcode.accept.mjs --live --duplex --stream-stop --policy
node test/zcode.accept.mjs --live --interact --policy --wide --shortcut
node test/zcode.accept.mjs --live --explore --policy --wide --shortcut
node test/zcode.accept.mjs --live --chief --policy --catalog --wide --shortcut --reopen --pet --recovery
node test/zcode.accept.mjs --live --skills --catalog --wide --shortcut
node test/zcode.accept.mjs --live --catalog --sessions --session-flow --connect-model --onboarding --feedback --wide --shortcut
node test/zcode.accept.mjs --live --catalog --sessions --native-question --question-follow --reconnect --wide --shortcut
node test/zcode.accept.mjs --live --catalog --extensions --mcp --wide --shortcut
node test/zcode.accept.mjs --live --office --pdf --wide --shortcut
node test/zcode.accept.mjs --live --multi --wide --shortcut
node test/zcode.accept.mjs --live --catalog --extensions --embedded --wide --shortcut
node test/zcode.accept.mjs --live --browse
node test/zcode.accept.mjs --live --work --shortcut --wide
```

用独立的 Electron 44 可执行程序运行 `electron.exe test/computer-use/viewport.mjs` 可在本地检查指针位置、选区、滚动和嵌套滚动框。加 `--force-device-scale-factor=1.5` 等参数可复测不同缩放比例。已在 100%、125%、150%、200% 下跑通。默认的桌面验收保持原画幅，使用 `--stream-stop` 时单独测试双击、放大按钮、收起和重连。

`--embedded` 需要在临时 ZCode 窗口逐次核对工具请求，确认目标是脚本输出的本机地址，且只操作全新的内置浏览器标签。请不要切换成自动批准。脚本比较三个入口的内容，在小狐娘内展开一次原生授权选项并收起，检查草稿仍在，随后等你逐次决定。打开网页后核对视频、可信点击次数、随机页码和任务结果。加上 `--decline` 可以只验证拒绝第一次请求并检查网页未打开。`--mcp` 会在临时配置允许一次专用测试工具。图片测试 `--image` 和 `conversation.live.mjs --live --assets` 需要明确同意将对应测试图片交给模型，未列入常规在线命令。

运行 `electron.exe test/computer-use/carry.mjs` 访问公开文档，单标签模式加 `--single`。运行 `electron.exe test/computer-use/browser.mjs --live` 复测公开网页，分别加 `--search`、`--resume`、`--tabs`、`--history`、`--explore` 检查站内搜索、从原地址继续、多标签对照、历史导航、跨文档逐页核对。省略 `--live` 时仍访问公开文档，使用脚本选择选项。`zcode.accept.mjs --live --open-browser` 会另外打开一个真实的空白浏览器窗口。

## 验证边界

- 0.5.2 的改口框有独立的发送箭头。输入新要求后应点该箭头或按 Enter。点操作条的「继续」会恢复原目标并清空改口稿。窄窗打开资料栏时，Esc 仍优先停止当前操作。请用右上角按钮收起资料栏。

- SSH 检查用测试文件服务模拟已经连接的 ZCode 远程项目，后续处理使用真实 CLI。未连接真实 SSH 开发机。机器人只验证了协议、本机开关、授权和回传范围，未使用真实微信、飞书、Lark 或 Telegram 账号发送消息。
- 在开发机见到 ZCode 自身的 `zcode:settings-changed` 监听数量警告。未集成 Galama 的基础构建也能复现。未提高阈值或屏蔽这条诊断。
- 静态检查无法覆盖旧版系统 DLL、显卡、DPI、中文输入、证书和 TLS。还需要在 Win7 SP1 x64 上测试托盘、休眠恢复、默认浏览器、.NET UIA、联网、项目写回和 CLI 退出。
- 在线任务和审批边界见[功能对照](parity.md)。程序完全退出后定时任务不在后台继续运行。
