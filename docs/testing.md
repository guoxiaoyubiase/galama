# Galama 0.3.0 验收记录

## 已验证的环境

开发机为 Windows NT 10.0.26300 x64。整包内置 Electron 44.2.0、Chromium 152.0.7977.76、Node 24.20.0。目标为 Windows 7 SP1 x64，目前没有 Win7 实机或虚拟机验收结果。静态导入清单无法覆盖系统 DLL 的全部导出、显卡、证书和 TLS 等差异。

桌面测试直接启动组装好的 ZCode-Win7.exe，使用独立的临时用户目录。截图来自测试对话。线上检查使用 OpenAI Responses 的 gpt-6-luna，派发测试还启动包内的 ZCode CLI。模型回复有随机性，以下记录适用于已运行的测试。

| 检查 | 本次结果 |
| --- | --- |
| 模块与资源 | 主进程和内嵌页的导入图与打包清单一致。六张形象 PNG 只在包中各存一份。两份上游 TypeScript 文件与去类型后的 JS 一致。 |
| 本机回归 | 26 项通过。包括并发、取消与恢复、重复确认、提醒去重、旧数据迁移、记忆失效、同名引用、冲突写回、文件检查及网页引文。 |
| Office 文档 | 四项通过。检查 Excel 单元格、最大表格、Windows 文本和 Word 段落，内容只作为文字。 |
| Windows 控件 | .NET 3.5、4.x 两种工具链均通过自有 Windows 窗体回读、预览按钮、控件变化、保护字段与取消测试。真正打开浏览器的请求也在本机开发构建中验证过。 |
| 独立助手与后台 ZCode | 11 项通过。涉及称呼和偏好、重启恢复、生成表格、否定指令、项目日志跟进、后台生成和写回 Markdown、工作期间聊天、删除记忆。 |
| 主动跟进 | 八项多轮提醒、编辑、忘记和联网查询测试通过。三项持续跟进验证了重启后读取真实变化、核对原文、两分钟内合并变化、空闲时不调用模型和断开项目后停止。 |
| 多版本 | 真实生成两份同名笔记并重启，引用前一份能答出旧版内容。在桌面端生成同名 Markdown 的两个版本，核对标题、正文、变更清单、独立复核和旧版回读。 |
| 桌面交互 | 左栏进入、直接启动、宽窄布局、深浅色、形象选择、草稿恢复、托腮和招手、拖动、未读、进度跳转、隐藏均通过。图片拖放、识图和缩略图恢复通过。只读浏览能沿 Python 官方文档的同站链接继续阅读并核对引文。 |
| 普通 ZCode 数据 | 测试前后比较 session、message、session_input、session_entry、tasks、projects、session_creation_commands 七张表，行数保持一致。额外校验可见顶层窗口集合不变，旧版扩展侧栏未挂载。 |
| 运行时与整包 | Check.cmd 对应六项检查通过。核对了 31,872 个包内文件、5 个外部文件、Electron 的 ASAR 校验记录、18 个二进制文件的针对性导入检查和 ZIP CRC。 |

### 本轮实际发现并修复的行为

- 引用一份旧笔记时，较新的同名笔记曾干扰回答。现在按 ID 回读选中的交付，排除其他版本的历史和摘要。另有跨会话、篡改、重启和单文件引用测试。
- 已关联项目时曾对给定文件名再次询问目录。现在每轮明确告知模型项目选择状态和相对路径规则。用真实构建日志重复检查，触发一次提醒。
- Markdown 标题曾被写成普通文本并被独立复核拦下。现在明确要求 Markdown 标题语法，复核时传入实际变更清单和未能计量的条目数。
- 对话框快速切换文件时，曾短暂显示上一个文件。关闭时清空内容，预览和测试均按真实文件 ID 核对。

## 如何复测

先按 [README](../README.md) 构建。以下命令从仓库根目录在 PowerShell 中运行。

```powershell
npm run check
npm test
python test/computer-use/documents.py -v
node test/computer-use/native.mjs
$env:GALAMA_TEST_RUNTIME = (Resolve-Path 'dist\ZCode-4.0.0-win7.1-Galama-0.3.0-x64').Path
node test/zcode.accept.mjs --wide --shortcut --pet --portrait
```

下列命令会真实计费。需要运行环境已配置个人密钥。请在开发机空闲时使用，桌面测试会显示隔离的 ZCode 窗口。测试辅助程序会输出临时目录路径，便于核对截图和本机记录，测试目录不打入发行包。

```powershell
node test/independent.live.mjs --live
node test/turns.live.mjs --live
node test/follow.live.mjs --live
node test/reference.live.mjs --live
node test/zcode.accept.mjs --live --wide
node test/zcode.accept.mjs --live --wide --work --shortcut
node test/zcode.accept.mjs --live --wide --image
node test/zcode.accept.mjs --live --wide --browse
node test/zcode.accept.mjs --live --wide --pet --portrait
```

`--open-browser` 会额外打开一个真实的空白浏览器窗口，不包含在上述命令中。提醒、持续跟进测试使用可控时钟，真实读写临时文件，无需等待一天。

## 已知边界和待验证项

- 在开发机上见到 ZCode 自身的 `zcode:settings-changed` 监听器数量警告。未集成 Galama 的基础构建也能复现。没有为了通过测试关闭诊断或提高警告阈值。测试期间未见它影响任务和聊天。
- 界面测试对当前用户的旧 ZCode 项目不做清理。旧版产生的历史可继续在原位置查看。是否有新的普通会话以测试前后的数据库对比为准。
- 目前只验证了受支持的公开网页、应用和 Windows 控件。没有测试账号登录、敏感操作、任意界面自动化和整套项目构建。请求超出实际支持范围时应由用户接手。
- 在 Win7 机器上先检查系统组件和签名更新，使用短路径解压，先运行 Check.cmd。还要验证 DPI、中文输入、托盘、免打扰、休眠恢复、断网、证书、默认浏览器、.NET UIA、项目写回和 CLI 退出。结果请与系统版本、运行库和失败步骤一起记录。
