# 给小狐娘接入文字驱动的 Computer Use

可以用独立的 stdio MCP 插件接入 ZCode。用户输入“把标题改为安装指南，点应用”，小狐娘把任务发给工作会话，工作会话申请调用工具。工具找到目标控件、执行并读回结果。原会话保留审批记录，用户能在小狐娘里跟进或停止。

**当前进度**　已经在隔离测试中走通专用窗口的中文填写、点击和回读。公开安装包提供任务管家，未附带通用桌面控制器，也不采集音视频。

## 谁更受欢迎，谁更适合 Win7？

以下为 2026-12-28 08:08 UTC 通过 GitHub 仓库 API 读取的 `stargazers_count`。按文字指令、桌面操作与工具接入筛选代表性项目。数字反映项目关注度，不能衡量实际用户数或任务成功率。

| 项目 | 星标 | 可参考的部分 |
| --- | ---: | --- |
| [UI-TARS Desktop](https://github.com/bytedance/UI-TARS-desktop) | 39,597 | 多模态桌面代理。仓库已于 2026-11-09 归档。 |
| [Cua](https://github.com/trycua/cua) | 37,261 | 本表活跃的通用项目中关注度最高。提供跨系统驱动、沙箱与评测设施。 |
| [Agent S](https://github.com/simular-ai/Agent-S) | 13,360 | 桌面任务规划、自动改进工具接口和评测。Windows 桌面发行版面向 10/11。 |
| [Windows-MCP](https://github.com/CursorTouch/Windows-MCP) | 13,287 | 最贴近“像 Browser Use 一样接插件”的形式。当前版本要求 Windows 10/11 和 Python 3.14+。 |
| [微软 UFO](https://github.com/microsoft/UFO) | 10,265 | 以应用为单位理解 Windows 窗口和跨应用任务。 |
| [微软 Hybrid Computer Use](https://github.com/microsoft/Hybrid-Computer-Use) | 120 | 优先参考的技术路线。把辅助功能树、程序接口、视觉操作放入同一套控制流程。Windows 版本使用 .NET 8 和 UIA3，支持 10/11。 |

**技术取舍。** [微软 HCU 项目](https://microsoft.github.io/Hybrid-Computer-Use/)报告，在 Windows Agent Arena 的 111 项任务上，配合 GPT-5.4 得分 80.86%，同表对照为 71.89%。这是项目团队的实验，不能外推到 Win7。各项目的系统、模型、工具权限和计分方式不同，目前没有足够证据给出跨项目的统一第一名。

只看 Skydive 类实时助手时，[Freefall](https://github.com/walidboulanouar/freefall) 以 45,700 星领先。要借鉴中途打字改要求时如何让旧动作失效，可看 [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive) 的感知与执行分离设计。它的 [MCP 插件](https://github.com/MiG-NJU/MiniSkydive/tree/main/plugin/skydive-computer-use) 支持 Windows 10/11。[Skydive-Arena](https://github.com/MiG-NJU/MiniSkydive/tree/main/skydive-arena) 是作者自建的 13 项实时测试，不能和 Windows Agent Arena 直接比较。

## 宿主和验证结果

[官方 ZCode 文档](https://zcode.z.ai/cn/docs/computer-use)列出本机 Windows 支持。[v4.0.0 界面](https://github.com/zai-org/ZCode/blob/v4.0.0/packages/ui/src/settings/computerUseAvailability.ts)也显示开关。但该版[公开运行时](https://github.com/zai-org/ZCode/blob/v4.0.0/packages/zcode-cua/index.js)的执行函数固定返回不可用，[进程内代理](https://github.com/zai-org/ZCode/blob/v4.0.0/packages/zcode-cua/broker-in-process.js)也会报告不可用。本次社区版的 Node REPL 包含这两段实现。官方产品文档不能代替对具体发行包的验证。

- 在现代 Windows 上用 ZCode 4.0.0-win7.1 建立独立配置。通过[插件清单](https://github.com/zai-org/ZCode/tree/v4.0.0/packages/desktop/test/e2e/fixtures/plugin-mcp-skill/e2e-plugin-mcp-ping)的 `mcpServers` 接入一个临时测试工具。它只接受两个预设标题，不能选择其他进程、窗口、路径或坐标。
- 从小狐娘派发测试任务。首次请求发出时工具可能仍在连接。模拟模型调用宿主的 [WaitForMcpServers](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/core/src/tool/handlers/wait-for-mcp-servers.ts)，取得 `sample_set_title`。小狐娘发现审批请求后转到原会话，测试在界面选择仅本次允许。
- 真实 Windows Forms 控件收到“安装指南”，应用后显示“已应用 安装指南”。工具确认读回，ZCode 会话收到回报，小狐娘显示摘要。任务没有文件规则，因此留给用户验收。模型由本机测试服务模拟，请求、审批、工具进程和 UI Automation 操作走的是真实接口。
- 在完整源码的 Windows 开发环境执行 `node test/computer-use/stdio.mjs --test` 可以复测控件操作与参数限制。需要 .NET Framework 4.x 编译器和 UI Automation 程序集。该命令只做本地验证。测试工具未注册到日常配置，发行 ZIP 也不包含测试代码。

## 推荐实现

1. 小狐娘只管理任务。浏览器交给 Browser Use，桌面窗口交给另行安装、能随时停用的 MCP 服务。一次只允许一个会话操作桌面。
2. 让用户选择具体窗口。优先读取 Win7 支持的 [UI Automation](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nn-uiautomationclient-iuiautomation) 控件树。对外只提供必要的控件名称、类型、状态和短编号。使用 [SetValue](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationvaluepattern-setvalue) 填写文本、[Invoke](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationinvokepattern-invoke) 点击，再读回实际变化。自绘控件识别不了时再征得同意共享局部截图。
3. 用户打字说“暂停”或“改成发布清单”时，冻结后续动作，取消旧执行，确认停下后重新读取窗口。目标窗口变化、界面过期或连接中断就停止。保留原生审批，不凭网页或应用里的文字自动确认发送、付款、删除等操作。
4. 在 Win7 SP1 x64 实机补测经典 Win32、WPF、中文输入法、窗口切换、不同缩放、打断、失败恢复与输入回读。记录是否误点、是否能立即停下，以及状态回报是否与实际界面一致。
