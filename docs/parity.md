# Galama 0.8.0 的 Bunny 功能验收

截至 2026 年 12 月 29 日，按下表的 **20 组使用场景**，14 组主要路径跑通，6 组部分覆盖。按整组计算为 **70%**。若每个部分覆盖项记半分，(14 + 6 × 0.5) ÷ 20 得 **85%**。这是本项目对功能范围的估算。各组权重相同，没有按代码行数、移植文件数或测试用例数计分，也没有将未验证的功能算作通过。

依据 [Bunny 概览](https://code.minimax.cn/docs/bunny/overview)、[多事项与长对话](https://code.minimax.cn/docs/bunny/multi-item-and-long-chats)、[模型与额度](https://code.minimax.cn/docs/bunny/models-and-quota)、[定时与跟进](https://code.minimax.cn/docs/bunny/schedules-and-remote)、[安全和反馈](https://code.minimax.cn/docs/bunny/security-and-faq)、[扩展说明](https://code.minimax.cn/docs/llms.txt) 和 [MiniMax Code 0.8.5 源码](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967)，再结合 ZCode 的项目管理、[电脑操控](https://code.minimax.cn/docs/code/desktop/computer-use) 和 [内置浏览器](https://code.minimax.cn/docs/code/desktop/browser) 实测。桌面体验按小狐娘的设计范围验收。语音、远程协作、独立聊天小窗、MiniMax 账号和计费不在分母内。开发机目录单独计分。仅保留可选的本人私聊适配，尚未连接真实微信或飞书账号。

| # | 使用场景 | 判断 | 已验证的范围和限制 |
| --- | --- | --- | --- |
| 1 | 主对话和桌面入口 | 跑通 | ZCode 左侧独立入口，主内容区和右栏，主对话、文字 PET 和快捷方式共用草稿。常规对话与后台处理不增加项目消息。见 [桌面验收](../test/zcode.accept.mjs) |
| 2 | 多任务和依赖 | 跑通 | 同时处理两个项目，等待前序结果并汇总。并发上限 20 项有队列测试，实际双项目用 6-luna。见 [协调验收](../test/coordinator.live.mjs) |
| 3 | 事项 | 跑通 | 自动归类、手动固定、长期目标、简报和版本、项目规则、归档恢复。见 [事项测试](../test/coordinator.test.js) |
| 4 | 本地交付 | 跑通 | 可核对的 Word、Excel、文本交付。项目工作副本、差异预览、逐文件确认写回及备份。见 [桌面验收](../test/zcode.accept.mjs) |
| 5 | 检查和返工 | 跑通 | 原文证据、文件和清单检查、独立复核、测试失败后修复、限额和过期证据。见 [返工测试](../test/rework.test.js) |
| 6 | 本机审批和状态提醒 | 跑通 | 待批准、待回答、进展、未读定位、表情、授权模式和停止。对话内允许一次、拒绝或打开 ZCode 原生选项。核对任务、回合和工具参数，敏感表单由 ZCode 显示。见 [许可测试](../test/native-permissions.test.js) 和 [桌面验收](../test/zcode.accept.mjs) |
| 7 | 记忆和偏好 | 跑通 | 跨重启使用、纠错、期限和事项范围。闲时整理可单独启用。见 [记忆验收](../test/memory.live.mjs) 和 [整理验收](../test/upkeep.live.mjs) |
| 8 | 长对话 | 跑通 | 历史检索、分页、长文续读、原消息定位、摘要和只读工具预算。见 [历史验收](../test/conversation.live.mjs) |
| 9 | 定时工作 | 跑通 | 提醒、计划调研、日志和项目检查。时区、Cron、次数和改期。完全退出后不会唤醒系统，重开最多补跑一次。见 [定时测试](../test/assistant.test.js) |
| 10 | 主动跟进 | 跑通 | 文件和构建变化、到期与阻塞提醒。原任务状态、授权和完成结果回到主对话。见 [跟进验收](../test/follow.live.mjs) |
| 11 | 管家与任务模型 | 跑通 | 预设、独立选择、推理强度与本机用量。可选将任务模型接入 ZCode，实测 6-luna 原生两轮对话。见 [原生验收](../test/sessions.desktop.mjs) |
| 12 | 重新开始、重置和恢复 | 跑通 | /new-bunny、手动备份、重置和按版本恢复。旧审批不自动执行。见 [备份测试](../test/checkpoints.test.js) |
| 13 | 左侧项目与原任务 | 跑通 | 在左侧登记本机项目，名称和置顶管理，查看原对话、新建、续发、排队、分支、停止、跟进、归档和恢复。实测从小狐娘和 ZCode 左侧各发起一轮。中途结束跟进，再接回同一个待答问题，提交答案并核对该回合的执行结果。见 [任务测试](../test/sessions.test.js) |
| 14 | 跨重启续做与接手 | 跑通 | 已实测本地文件任务在写入期间暂停、交接、正常退出和重启。聊天可补充要求并确认一次，原生任务按原回执重新跟进。后台异常恢复用执行中的数据库快照验证，仅保留最后一次完整核对的草稿。见 [任务验收](../test/coordinator.live.mjs)、[中断与并发](../test/coordinator.test.js) |
| 15 | 附件与原件回读 | 部分 | 一条消息上限 6 份附件，其中图片最多 4 张。可提取 Word、Excel、PowerPoint 和含文本 PDF 的文字并本机预览。回读原件需开启保留，扫描件未做 OCR。见 [附件测试](../test/assets.test.js) |
| 16 | Computer Use | 部分 | MiniSkydive 文字双工、窗口或整屏实况、跨应用逐个确认、指定前缀的单行文字经核对后填写、查看进度、接管与急停。支持标签、列表、树、下拉框、滚动、状态等待、普通空白字段和指定安全按钮，部分单窗口任务可从下一步继续。尚无 MiniMax 私有的后台隔离桌面，未支持任意坐标或画布。见[跨应用验收](../test/computer-use/desktop.mjs) |
| 17 | Browser Use | 部分 | 复用上游浏览器回合状态。隔离页可保留、多标签切换、切换预览宽度、暂停后手动浏览、选取原文、继续当前网页和离线预览单个 HTML。已测站内检索、历史导航、多页引文与实况。动态页由用户选定项目后使用 ZCode 官方插件并在对话核对授权。未提供完整开发者工具或任意网站的登录及提交。见[保留网页](../test/computer-use/carry.mjs)、[离线页面](../test/computer-use/local.mjs)和[动态页](../test/embedded.desktop.mjs) |
| 18 | 扩展和工具 | 部分 | 已启用的技能、斜杠命令、插件市场、项目级插件启停和原生 MCP，实测一次性授权的本地工具。依赖 ZCode 已提供的插件及服务，不包含 MiniMax 的专有扩展环境。见 [扩展测试](../test/extensions.test.js) |
| 19 | SSH 开发机 | 部分 | 已连接的远程目录只取受限快照，交给本机工作副本处理。未实测远端主机，未支持远端命令执行、重连和写回。见 [项目服务](../desktop/window/project-services.mjs) |
| 20 | 问题反馈 | 部分 | 复用 Bunny 七天窗口和状态分类，本机预览和复制统计，可打开 Galama 的 GitHub Issue 模板，内容由用户核对后自行提交。未接入 MiniMax 客服或上传原始日志。见 [诊断测试](../test/first-use.test.js) |

## 如何理解这两个数字

这两种算法采用相同的分母。按主流程跑通计数，14 ÷ 20 为 70%。把另外 6 组各计 0.5 分时才得到 85%。半分是约定的权重，不能用来估算剩余工时。这里的 20 组按本项目的使用场景划分，包含 ZCode 适配项。MiniMax 没有为 Galama 提供官方覆盖率评定。

0.8.0 在第 1 组增加了角色分层动画、触摸反馈和可选桌面漫步，沿用原来的评分。0.7.0 扩大了第 16、17 组的可执行范围。桌宠作为统一的操作和通知入口，沿用原分组，不额外加分。跨窗口和跨对话有新增实测，两个组仍保留“部分”。上游公开仓库中的 [Computer Use 入口](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/computer-use/index.ts) 未提供其 Windows 后台桌面的完整实现。Galama 使用已批准的本机窗口，与 [MiniMax 的桌面产品说明](https://code.minimax.cn/docs/code/desktop/computer-use)仍有差距。

### 同一请求在三个入口的处理方式

- 在主对话、右侧「活动」和输入框上方的「待处理」看到同一个项目、当前操作、参数和选项。任一入口处理成功后，其他入口也刷新。未处理就收起会保留草稿。
- 由 ZCode 左侧启动的任务，可从「活动 → ZCode 任务」选中原任务并点「跟进并处理」。已经跟进同一回合时会打开现有卡片。一次许可不适用于后续步骤，重复点击不再次执行。
- 小狐娘的四档授权作用于自己的常规操作。ZCode 原生任务保留项目或任务权限。更改项目规则、权限模式、插件或钩子信任时，必须按原生界面的范围确认。不会把小狐娘的「始终授权常规操作」自动换成项目完全访问。
- 测过单次允许、拒绝、收起、回答问题及无效回执。项目长期授权和模式切换只核对了选项，未改动个人配置。钩子信任和插件安装只验证了请求路由。无法唯一定位请求时保留原任务入口。系统提权、登录、验证码和支付须由本人在对应界面操作。

## 验收环境

打包和实际界面验证在 Windows NT 10.0.26300 x64 上完成，使用 Windows 7 社区兼容运行时。Windows 7 SP1 x64 真机兼容性单独待验。6-luna 实测与模拟时钟、队列上限、故障注入等确定性测试各有用途。表格里的“跑通”指列明的主要路径，不能推断所有网站、所有程序或所有用户配置都能执行。

[构建](../README.md) · [分层设计](architecture.md) · [可复测步骤](testing.md)
