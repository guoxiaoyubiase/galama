# galama · 小狐娘

在 ZCode 里打字交代工作。小狐娘能跨项目跟进任务，把需要你决定的事放在输入框上方。你也可以让她按文字指令做表格、写文档、填入选中的 Windows 文本框。每次操作电脑前，先看预览，再逐步确认。

[下载 v0.2.0 插件包](https://github.com/guoxiaoyubiase/galama/releases/download/v0.2.0/galama-0.2.0.zip) · [SHA-256](https://github.com/guoxiaoyubiase/galama/releases/download/v0.2.0/galama-0.2.0.zip.sha256) · [测试与兼容性](docs/testing.md) · [电脑操作指南](docs/computer-use.md)

![ZCode Win7 社区版中，左侧菜单、右侧标签和头像旁都显示小狐娘](docs/screens/desktop.png)

上图是带[小狐娘头像和项目名补丁](integration/README.md)的社区版。菜单、标签页、头像右侧、消息署名、桌面小窗和新建的管家项目都显示 **小狐娘**。独立安装插件也有完整的面板和四张插画，未经修改的宿主在导航位置用星光图标，新建的管家项目名默认为 galama。

**Windows 7 SP1 x64 为实验性目标。** 已在 Windows NT 10.0.26300 x64 上使用 [ZCode Win7 社区版 4.0.0-win7.1](https://github.com/guoxiaoyubiase/zcode-win7) 测试。尚未在 Win7 实机或虚拟机验收。需要支持 ZCode 扩展 API `^1.4.0` 的桌面端。下载包只含插件、安装脚本、插画和说明，宿主需另行准备。

## 安装到 Win7 社区版

1. 退出 ZCode，包括托盘里的进程。下载并解压整个 `galama-0.2.0.zip`，例如放在 `D:\Tools\galama-0.2.0`。保留包含 `.claude-plugin` 的目录，插件市场会记录这个路径。
2. 把社区版的 **`ZCode-Win7.exe` 拖到 `Install-galama.cmd` 上**。脚本调用宿主自带 CLI 校验插件、添加本地市场并安装到社区版用户配置。无需单独安装 Git、Node.js 或 Python。
3. 重启 ZCode，在左侧菜单点 **小狐娘**。本机提醒、创建本地文档和控件自检无需模型。要派发工作，请先打开本地项目，选好模型并审阅会话授权提示。通知可以关闭。

插件市场、已安装列表和授权框中的英文名为 **galama**，标识为 `galama@galama-community`。市场卡片从本仓库的版本标签加载小狐娘图标，离线时 ZCode 可能显示默认图标。面板与悬浮窗使用包内插画。

**从 0.1.x 升级**　关闭旧悬浮窗和 ZCode，备份插件数据目录，解压到新目录并重新安装。原有话题、任务和设置会保留。0.1.0 可能丢失文字检查，请对照原始要求复核旧任务，尤其是只有“文件存在”的任务。见[实测记录](docs/testing.md)。

如果使用已有的 ZCode CLI，请确认它与桌面端指向同一配置目录。在解压目录中运行以下命令也能安装。

```powershell
zcode plugins validate "$PWD\plugins\galama"
zcode plugins marketplace add "$PWD"
zcode plugins install galama@galama-community
```

要停用，可在插件市场里禁用 galama。要卸载并保留数据，可在相同配置下执行 `zcode plugins uninstall galama@galama-community --keep-data`。先检查原会话，停用插件不会自动中止 ZCode 已在执行的工作。

## 第一次用

| 在哪里输入 | 可以直接试的例子 | 下一步 |
| --- | --- | --- |
| 管家 | `15分钟后提醒我核对安装包签名` | 核对本机时间，保存提醒。 |
| 管家 | `记事本写下：周五检查发布清单` | 预览后新建 TXT，文件卡片回到对话。 |
| 电脑 | 点“试试连续操作” | 先确认笔记，再看表格。可以随时取消剩余步骤。 |
| 电脑 | `把安装和签名核对整理成两行 Excel 表，再写一份简短的交接说明。` | 选择“模型规划 → 自动规划”，逐项核对。 |
| 电脑 | 点“控件自检” | 在临时示例窗口测试中文填写、回读、点击和目标变化保护。 |

管家输入框底部显示“仅在本机处理”时，指令由本地规则识别。其他聊天消息会进入 ZCode 模型会话。只希望在本机处理时，请直接使用 **电脑 → 本机预览**。详见[格式、范围和限制](docs/computer-use.md)。

## 管家如何主动跟进

| 窄侧栏 | 点击铃铛 | 分步预览 |
| --- | --- | --- |
| ![在聊天中提示最需要处理的一项](docs/screens/nudge.png) | ![审批优先，验收稍后处理](docs/screens/activity.png) | ![第二步单独确认](docs/screens/sequence.png) |

正常工作时显示进度。需要审批、回答问题、核对异常或验收时，窄侧栏优先显示一项，宽面板在右侧同步列出动态。点击顶部铃铛可查看全部话题、接下来的提醒和最近结果。检查失败时，可让小狐娘[拟好返工要求](docs/screens/follow-revision.png)，编辑后再决定是否发送。点“进度表预览”可把最近 99 项任务整理成 Excel。

![宽面板里的对话和管家动态](docs/screens/activity-wide.png)

可推迟 15 分钟或 1 小时，也可忽略某次任务动态。状态变化后新问题会再次出现。设置中可调整跟进间隔、设置跨午夜的免打扰时段或关闭系统通知。默认 30 分钟后，对仍未处理的审批、待核对结果和验收事项再提醒一次。长时间运行或排队也会提示。主动跟进使用本机状态，不额外调用模型。**请保持 ZCode 和插件运行**，退出期间到期的提醒会在重新启动后出现。

## 跨项目派发与验收

例如，输入“核对 README 里的安装步骤，另整理一份发布前检查清单”。没有可用模型时，也可点 **新建任务** 手写草稿。

| 管家 | 任务 | 设置 |
| --- | --- | --- |
| ![管家起草两项工作](docs/screens/plan.png) | ![一项待处理，一项通过检查](docs/screens/work.png) | ![形象、模型和并发数](docs/screens/settings.png) |

- **规划**　每轮最多生成 6 个草稿。话题有各自的消息和备忘，共用一个管家会话。需要隔离后续上下文时，可在设置中更换主会话。
- **派发**　先改好说明、指定本地项目、核对规则，再点“确认派发”。一批最多 12 项，不同项目默认最多并行 2 个，可选 1 至 3 个。同一项目按顺序处理。暂停只阻止新的派发。
- **跟进**　需要审批或回答问题时，点“去 ZCode 处理”。发送回执不明确时会显示“待核对”，请先检查原会话。插件不会自动重发不确定的请求。进度小结使用当前话题最近 24 项任务。
- **验收**　每项可配置至多 8 条规则，检查文件存在、包含文字、不含文字、标题包含。只核对你确认过、会话也在本轮报告过的同名相对路径。文本限 1 MiB 以内的普通 UTF-8 文件。不支持的路径、缺少的证据或没有规则的任务交给你核对。
- **返工**　可以把修改意见发回原会话。如果指定文件必须出现某句原文，勾选[新增“必须包含”检查](docs/screens/revision.png)，选择原规则中的文件并逐行输入。原有检查保留，每项任务仍最多 8 条规则。自动返工只在你事先勾选、回报完整且文字或标题检查明确失败时执行一次。最终验收由你决定。

## 四张小狐娘插画

| 迎接 | 读书 | 专注 | 点赞 |
| :---: | :---: | :---: | :---: |
| ![迎接](plugins/galama/art/glm.png) | ![读书](plugins/galama/art/study.png) | ![专注](plugins/galama/art/focus.png) | ![点赞](plugins/galama/art/success.png) |

默认按状态切换。规划或需要你处理时读书，工作时专注，检查通过或验收后点赞。空闲时约每分钟换一张。点击顶部头像或欢迎图可以换图，自动模式下预览最多一分钟。**设置 → 小狐娘形象** 可以固定一张，固定时点头像会记住新选择。图片随包提供，切换时不联网、不调用模型。

## 可选桌面悬浮窗

<img src="docs/screens/monitor.png" alt="桌面小窗显示优先提醒、任务计数、动态和电脑入口" width="302">

在设置里勾选“生成桌面悬浮窗状态文件”并保存。手动运行 `plugins\galama\galama-monitor.cmd`，也可从设置复制已安装的启动文件路径。脚本用本机 .NET Framework 的 C# 编译器生成 `%LOCALAPPDATA%\galama\Monitor\galama-monitor.exe`。缺少编译器时可仅使用插件面板。

小窗显示分类、数量和优先提示，隐藏项目名、文件名和聊天正文。可以拖动或折叠，按 Esc 或点右上角关闭。超过 65 秒没有更新时显示等待状态。点“查看动态”或“电脑操作”只会请求 ZCode 打开对应界面。关闭输出后，插件会移除状态文件。

## 权限和数据

- 插件使用 ZCode 的 `sessions.write` 和 `notifications`，未申请 `sessions.fullAccess`。前者是范围较大的会话读写权限，插件只跟进自己建立的任务。ZCode 仍负责工具权限和审批。规划、派发、小结及返工会使用你的模型额度，工作会话可能修改项目文件。
- 默认在 `%LOCALAPPDATA%\ZCode-Win7\.zcode\cli\plugins\data\galama@galama-community` 保存本地明文 `galama.json`，包括话题、任务、路径、提醒、模型回复摘要和最近文档记录。新建文件位于该目录的 `documents` 内，卸载前请另行备份。首次使用管家工作区会创建 `workspace\AGENTS.md`，已有文件会保留。
- 面板的本机功能以当前 Windows 用户权限工作。打开文档、打开网页、选取控件和自检会按需使用本机 .NET Framework 3.5 或 4.x 编译随附源码。选取只取鼠标下的一个控件及其所属窗口信息，原值不写入记录。本机操作不需会话授权，请只安装信任的插件。网站和搜索服务会收到你确认访问的内容。
- 可选小窗读取 `status.txt`，导航时只写入临时的 `panel-request.txt`。系统通知仅发送分类和数量。未加入云端常驻电脑、开机自启、麦克风采集或屏幕录制。截图来自隔离的示例项目。普通使用沿用 ZCode 的模型配置，无需向插件另交密钥。

## 设计参考

| 公开资料 | 在小狐娘里的处理 |
| --- | --- |
| [ChatGPT Dots 的 Activity](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot) | 用铃铛集中展示进行中、待处理和最近结果。头像仍用于切换形象。 |
| [MiniMax Code Bunny 工作区](https://code.minimax.io/docs/bunny/quick-start)和 [Bunny Island](https://code.minimax.io/docs/bunny/overview) | 输入框上方显示当前最急的一项，宽面板另有动态栏。可选小窗提供桌面入口。 |
| [Meta Muse](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) | 用户决定可用权限。文件和检查结果回到原话题，便于接着处理。 |
| [Grok Bot 主动建议](https://docs.grok.com/grok-bot/initiative)与[单次审批](https://docs.grok.com/grok-bot/security/approvals-and-auto-review) | 建议可暂缓或忽略。返工意见先拟稿，电脑动作逐步预览，逐步授权。 |

这些交互由插件本地实现。主动跟进只看插件内已有的工作和提醒，不会主动读取邮箱、日历或其他应用。

## 开发和致谢

开发环境需要 Node.js 24+，打包使用 Python 3.11+。修改 `ui/` 后执行 `npm run build`，并运行 `npm test`、`npm run check` 和 `npm run package`。生成的单文件页面随源码提交，插件安装后能直接运行。详见[验证方法](docs/testing.md)。

感谢 **[ZCode](https://github.com/zai-org/ZCode)** 公开 Jarvis 的架构和宿主示例，感谢 **[DSH Win7](https://github.com/factfinding/dsh-win7)** 的兼容工作。任务检查复用了 **[MiniMax Code](https://github.com/MiniMax-AI/minimax-code)** 的开源代码。感谢 B 站 **[ZipZipPipe](https://www.bilibili.com/opus/1233069202138464289)** 的 GLM 娘角色设计，四张插画由 GPT Image 生成。

本项目独立维护。新增代码使用 [Apache-2.0](LICENSE)，第三方代码和角色原案的说明见[来源与许可](plugins/galama/NOTICE.md)。
