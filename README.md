# Galama · 小狐娘

Galama 是集成在 **ZCode Win7 社区版** 中的文字管家。点左侧「小狐娘」，就能在同一条主对话里交代多项工作。切回项目继续编程时，后台 ZCode 仍能执行、检查和返工。需要你决定时，输入框上方会出现提醒。结果和文件都回到小狐娘，普通项目会话保持独立。

**0.4.1** 直接移植了 MiniMax Code 的部分 Bunny 运行时代码。页面沿用 Dots 风格的主对话与右栏，小狐娘保留六种形象和可选的迷你界面。没有语音或独立聊天窗口。仓库发布源码、构建脚本、测试和视觉资源。安装需要按下文组装 ZCode 桌面整包，插件市场无法直接安装。

![两个项目在后台核对 README，主对话收到真实 Excel 交付，右栏保留工作记录](docs/screens/chat.png)

[构建](#构建-windows-版本) · [运行时与界面分层](docs/architecture.md) · [功能对应与限制](docs/parity.md) · [验收与复测](docs/testing.md) · [致谢](NOTICE.md)

## 第一次使用

1. 升级前从系统托盘退出旧版并备份 `%LOCALAPPDATA%\Galama\data`。原插件如仍在运行，先在插件管理中停用 `galama@galama-community`，保留数据。从 0.3.0 升级时会在 `data\backups` 生成升级前的数据库快照。0.3.0 无法直接打开升级后的数据库。0.4.1 沿用 0.4.0 的数据库格式。
2. 运行整包中的 `Check.cmd`。给当前 Windows 用户设置环境变量 `OPENAI_API_KEY`，重新启动 ZCode。默认模型为 `gpt-6-luna`，需有相应 API 权限和额度。不要将密钥发到聊天或写进代码。
3. 启动 `ZCode-Win7.exe`，点左侧「小狐娘」。也可运行 `ZCode-Win7.exe --galama` 直接打开。普通 ZCode 项目的模型配置独立。打开「自定义」检查密钥载入状态和模型搭配，发送第一条消息验证调用。
4. 点输入框旁的「＋ → 关联项目 → 从 ZCode 选择」，或自己选一个允许交给模型的文件夹。输入 `@` 选择已启用的项目、用户或插件文本技能。工作范围可以在「活动 → 我的事项」里固定。

## 你可以这样用

| 直接发给小狐娘 | 运行方式 |
| --- | --- |
| 分别读这两个项目的 README.md，核对组件名、语言和版本号，等两项都完成后汇总成一个 Excel。 | 在两份工作副本上分别执行。等前序结果通过后，依据原文生成表格并复核。 |
| 继续刚才那项工作，投放区域选华南。 | 在主对话补充待答问题，也可以引用原工作或换任务接手，核对并确认后继续。 |
| 让 ZCode 改这个模块，跑现有的 Node 原生测试。如果失败，根据报错修一次。 | 仅在确认范围内处理副本。检查真实退出结果和改动，按返工上限复验。预览后可逐文件决定写回。 |
| 每周一、周四北京时间上午九点检查 README.md 的发布版本，共做三次。 | 先确认项目、频率和费用。可在「自定义 → 定时任务」查看或暂停，也可在对话中改时间和剩余次数。 |
| 持续跟进进度.md，有变化就告诉我改了什么。 | 在本机比较变化。确认后用模型解释变更，合并短时间内的连续更新。也可以监听文本构建日志，获准后在副本中尝试修复。 |
| 记住，我希望周报先列风险。 | 可在「记忆」中查看、修改、遗忘或暂停使用。事项简报只约束该事项。 |
| 帮我打开浏览器。 | 直接启动支持的默认浏览器。按检测到的新窗口、前台窗口或仅发出启动请求分别汇报。 |
| `@browser-use` 打开指定的 HTTPS 文档，点进目标章节，附一句原文。 | 确认后使用独立浏览器。能跟随同站链接、定位标题、展开折叠内容并核对引文。 |
| `@computer-use` 在指定窗口填写这些原文，然后点预览。 | 先确认窗口与目标，逐步读取可用控件并核对结果。最多六步。还可从「＋ → 操作电脑」单独选择控件。 |

### 对话、文件和迷你界面

- 「活动」列出事项、等待批准、等待回答和已完成的工作。点事项可编辑名称、目标、简报与项目范围。可预览项目根目录的 `AGENTS.md`，选择需要的段落加入简报。
- 只读报告会核对原文位置和直接摘录的字段。若本机项目的确认卡明确写有复查次数，可以在限额内重读并复核。普通免确认请求不会自动追加付费复查。
- 「文件」支持预览、引用、另存、定位以及受控的本机项目写回。引用旧版时按具体文件核对。同名版本不明确时先让你选择。支持拖放或粘贴 PNG/JPEG，文本附件从「＋」选择。
- 「自定义」可以选择轮换形象、浅深色、免打扰、提醒、并发上限和返工次数。管家与后台 ZCode 可以分别配置模型和推理强度。模型用量是本地计量，不含服务商余额。
- 「…」可以搜索和切换对话，或回到主对话。点击未读数定位到最早一条未读。输入 `/new-bunny` 开启一段新上下文，原聊天、已保存记忆及关联项目保留。

![引用旧版交付](docs/screens/reference.png)

「自定义 → 迷你界面」默认关闭。开启后，切到其他 ZCode 页面即可拖动小狐娘、点笔写消息、点铃铛看未读与进展。点形象回主对话。两处共用草稿、附件和任务状态。

![默认托腮](docs/screens/pet-rest.png) ![未读时招手](docs/screens/pet-wave.png)

![ZCode 内嵌迷你界面](docs/screens/mini.png)

### 运行和数据边界

- 对话、工作、明文记忆、交付与备份保存在 `%LOCALAPPDATA%\Galama\data`。旧插件的可读记录尝试导入「旧版记录」。图片预览和未发送草稿只在本次运行期间保留。附件名和模型回复可能长期保存。
- 聊天、相关记忆、附件、选中的技能和任务需要的文本会发给 OpenAI。模型回复、联网、摘要、执行、复核、返工和定时查询均可能计费。可在授权模式里选「主动询问」。登录、验证和付款请本人操作。
- 每段对话最多关联 12 个项目。后台默认同时处理 3 项，可设置至 20。只处理筛选后的 UTF-8 文本副本。本机上限为每文件 1 MiB、共 2,400 份或 24 MiB。远端经已在线的 ZCode 服务读取，每文件 256 KiB、共 600 份或 8 MiB，交付留在电脑上。
- 后台 ZCode CLI 的文件写入限于本轮临时配置目录和获准修改的副本，检查任务只能读取副本。工作副本、Node 权限和工具白名单无法提供完整的操作系统级隔离。只选择可信项目。原项目已有的 Node 测试可能执行依赖及访问网络，只在了解代码后批准。写回本机项目前检查预览，已有文件先备份，原件已变更时停止。
- 远程协作默认关闭。需要 ZCode 已有的机器人、本人私聊和本机二次确认。可按需另行开启新请求的文字回传。审批和文件留在电脑上。真实第三方私聊和 SSH 服务器仍待联机验收。
- ZCode 常驻托盘时可以继续工作。完全退出后停止计时，重启再检查到期计划。不会定时唤醒关机或睡眠中的电脑。已中断的工作要由用户决定是否继续。

## 构建 Windows 版本

运行目标是 **Windows 7 SP1 x64**，目前是实验性适配。开发机上完成了实际桌面测试和静态兼容性检查，**尚未在 Windows 7 实机或虚拟机上验收**。系统组件要求、短路径解压、未签名程序和社区运行时说明见 [ZCode Win7](https://github.com/guoxiaoyubiase/zcode-win7/tree/f8082bc98bd2c1ba5b3ed5d7ad1ebaa1d49ceab6)。请先用整包内的 `Check.cmd` 执行 9 项离线检查，其中包括小狐娘后台的启动、事项重启恢复和 .NET UI Automation 加载。模型连通性另行验证。

在现代 Windows x64 开发机上准备 Python 3.11+、Node.js 24+、npm、7-Zip 和 Git。以下命令从 **Galama 仓库根目录** 运行。两个仓库并排放置。若已有同一版干净的基础构建，可跳过第一组。

```powershell
git clone https://github.com/guoxiaoyubiase/zcode-win7.git ..\zcode-win7
git -C ..\zcode-win7 checkout f8082bc98bd2c1ba5b3ed5d7ad1ebaa1d49ceab6
Push-Location ..\zcode-win7
python tools/build.py --seven "C:\Program Files\7-Zip\7z.exe"
python -m pip install --target cache/python pefile==2024.8.26
Pop-Location
```

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd test
$base = '..\zcode-win7\dist\ZCode-4.0.0-win7.1-x64'
$out = 'dist\ZCode-4.0.0-win7.1-Galama-0.4.1-x64'
python scripts/desktop.py --cache ..\zcode-win7\cache --base $base --out $out
python ..\zcode-win7\tools\verify.py --root $out --zip
```

构建会校验基础版本、归档和 CLI，输出目录必须尚不存在。用户不需要在 Win7 上安装 Node、Python 或 npm。详见[测试与已知限制](docs/testing.md)和[模块边界](docs/architecture.md)。

## 致谢与许可

感谢 [DSH Win7](https://github.com/factfinding/dsh-win7)、[ZCode](https://github.com/zai-org/ZCode)、[MiniMax Code](https://github.com/MiniMax-AI/minimax-code) 和小狐娘原画设定作者。交互设计参考 [ChatGPT Dots](https://chatgpt.com/dots/)。Galama 新增代码采用 [Apache-2.0](LICENSE)，移植的 MiniMax Code 源码及 Croner 保留 MIT 许可。详见 [NOTICE](NOTICE.md)。
