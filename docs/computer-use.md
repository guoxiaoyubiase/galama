# 用文字操作电脑

galama 0.2.0 在 **小狐娘 → 电脑** 提供两种入口。**本机预览** 使用固定的文字格式，联网和模型授权都不是生成预览的前提。**模型规划** 把你确认提交的要求发到新的 ZCode 会话，返回文档草案或操作清单。两者都需要在面板里确认每一步。

![ZCode 中的三步计划，正在核对第二步表格](screens/computer.png)

## 本机预览

在电脑页输入一条指令，按 Ctrl+Enter 或点击“本机预览”。也可在管家输入框使用 `电脑：` 前缀。出现预览后，请核对文件名、内容、域名和目标控件。文件可以直接点“确认新建”。网页和控件还有最后一次确认。

| 示例 | 结果和边界 |
| --- | --- |
| `记事本写下：周五核对安装包签名` | 新建 UTF-8 带 BOM、Windows 换行的 TXT 笔记。 |
| `Word：发布说明` 后另起一行输入正文 | 新建 DOCX。多行时，短首行作为标题。 |
| `Excel：编号\|任务` 后另起一行写 `001\|安装测试` | 新建 XLSX，所有单元格按文字保存，保留前导零。支持制表符、竖线或逗号分列，各行列数需一致，最多 100 行、16 列。不解析带引号的 CSV。 |
| `打开 https://example.org/` | 交给系统默认浏览器。仅接受完整 HTTPS 域名地址，拒绝带账号、显式端口、IP 或部分本机后缀的地址。请自己核对跳转和加载结果。 |
| `搜索：Windows 7 SP1 使用手册` | 在默认浏览器打开 Bing 搜索，确认访问后搜索词会交给该服务。 |
| `填写：安装指南` | 先选取普通文本框，核对后替换原有内容，读回并比较。 |
| `点击预览` | 先选取名为“预览”的按钮。只报告是否发出了调用，结果请看目标窗口。 |

要安排多步，可以点“试试连续操作”，也可以复制以下内容。

```text
分步：
记事本：周五核对签名
---
Excel：编号|任务|状态
001|安装|待检查
002|签名|待核对
---
打开 https://example.org/
```

每次 1 至 4 步，限独立的新建文件和网页操作。首步确认后停在“下一步预览”，需再看一遍内容才能继续。修改后会生成新预览。预览约 10 分钟有效，重启失效。取消后保留已经完成的步骤，出错时停止后续操作且不自动重试。请在重试前核对本机文件或目标窗口。

新文件保存在插件数据目录的 `documents` 中，使用独立文件名，不覆盖同名文件。写入后回读并核对摘要。最近 12 份文件可从面板打开或复制路径，历史文件不会因移出最近列表而删除。点“打开”时若文件已改变，请自行从本机查看。生成文件无需预装 Office，打开文件需要关联应用。

## 模型规划

点“模型规划”后可以选文档类型或“自动规划”。最多提交 4000 字，模型生成的正文合计最多 6000 字。新会话沿用 ZCode 的模型、权限和工具审批设置，可能消耗额度。不要输入密码、密钥或不希望发送的内容。

插件要求模型只返回预览数据或补充问题，不将所选窗口和原控件值放入请求。面板只接收笔记、Word、Excel 和你在这次要求中给出的完整 HTTPS 链接。模型不能借此指定本机路径、运行命令、代点控件或批准操作。需要上一步结果、缺少文件或依赖实时网页的任务，请先补全材料。模型仍可能误解要求，请检查每一项预览。

## Windows 控件

1. 先运行 **电脑 → 控件自检 → 开始自检**。[自检示例](screens/self-check.png)只操作程序自己创建的临时窗口，完成后自动关闭。它不读取鼠标位置，不会启动 Office 或浏览器。
2. 把普通 Windows 应用放到旁边。点“选取控件 → 开始选取”，在倒计时内把鼠标停到目标上，等待 5 秒，不需要点击。
3. 查看应用、窗口、控件名和覆盖提示。对选中的一个控件输入指令。2 分钟内确认一次，过期、窗口改变、原值改变或选取失效时需重选。

助手通过本机 .NET Framework 4.x 或 3.5 编译。用 [GetPhysicalCursorPos](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getphysicalcursorpos) 取一个点，用 [UI Automation](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nn-uiautomationclient-iuiautomation) 保持该控件的引用，再通过 [SetValue](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationvaluepattern-setvalue) 或 [Invoke](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationinvokepattern-invoke) 操作。不录音、不截屏、不模拟键盘，不遍历全桌面。

仅尝试 Win32、Windows Forms 或 WPF 公开的具名普通文本框和预览、查找、翻页、筛选、展开、折叠、缩放等按钮。浏览器网页、密码框、终端、发送按钮、没有名称的编辑区和许多自绘界面不支持。应用可能对填入文字立即作出反应。控件名无法保证业务含义，请只选取你了解的非敏感控件。操作时请勿切换目标或编辑原文。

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

## 为什么随包提供 Windows 助手

[官方 ZCode 文档](https://zcode.z.ai/cn/docs/computer-use)列出本机 Windows 支持。[v4.0.0 界面](https://github.com/zai-org/ZCode/blob/v4.0.0/packages/ui/src/settings/computerUseAvailability.ts)也显示开关。但该版[公开运行时](https://github.com/zai-org/ZCode/blob/v4.0.0/packages/zcode-cua/index.js)的执行函数固定返回不可用，[进程内代理](https://github.com/zai-org/ZCode/blob/v4.0.0/packages/zcode-cua/broker-in-process.js)也会报告不可用。本次社区版的 Node REPL 包含这两段实现。官方产品文档不能代替对具体发行包的验证。

本版通过面板直接调用有限的本机助手。下面是此前另行验证的 stdio MCP 扩展路线，适合需要把工具接入 ZCode 工作会话的开发者。

- 在现代 Windows 上用 ZCode 4.0.0-win7.1 建立独立配置。通过[插件清单](https://github.com/zai-org/ZCode/tree/v4.0.0/packages/desktop/test/e2e/fixtures/plugin-mcp-skill/e2e-plugin-mcp-ping)的 `mcpServers` 接入一个临时测试工具。它只接受两个预设标题，不能选择其他进程、窗口、路径或坐标。
- 从小狐娘派发测试任务。首次请求发出时工具可能仍在连接。模拟模型调用宿主的 [WaitForMcpServers](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/core/src/tool/handlers/wait-for-mcp-servers.ts)，取得 `sample_set_title`。小狐娘发现审批请求后转到原会话，测试在界面选择仅本次允许。
- 真实 Windows Forms 控件收到“安装指南”，应用后显示“已应用 安装指南”。工具确认读回，ZCode 会话收到回报，小狐娘显示摘要。任务没有文件规则，因此留给用户验收。模型由本机测试服务模拟，请求、审批、工具进程和 UI Automation 操作走的是真实接口。
- 在完整源码的 Windows 开发环境执行 `node test/computer-use/stdio.mjs --test` 可以复测控件操作与参数限制。需要 .NET Framework 4.x 编译器和 UI Automation 程序集。该命令只做本地验证。测试工具未注册到日常配置，发行 ZIP 也不包含测试代码。

## 兼容进度

已在现代 Windows 的隔离配置中验证，Win7 SP1 x64 尚待实机验收。详见[复测方法和检查表](testing.md)。
