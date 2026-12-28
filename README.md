# Galama · 小狐娘

Galama 把一个有独立对话、记忆和任务队列的文字助手嵌入 **ZCode Win7 社区版**。点左栏「小狐娘」进入主内容区。切回普通项目时，后台 ZCode 可以继续处理工作。小狐娘无需创建普通 ZCode 聊天来获取模型回复。

**0.3.0 采用 ZCode Desktop 主视图接入。** 旧版插件包和独立聊天窗口已经移除。原版 ZCode 的插件市场不能直接安装本版。此仓库提供适配源码、原创实现、图像资源、测试和构建脚本，不提供第三方桌面程序或账号。

![小狐娘主对话与右栏](docs/screens/chat.png)

## 直接使用

1. 从下面的步骤构建整包。退出其他正在使用同一数据目录的 ZCode Win7 实例。升级旧版时先在插件管理中停用 `galama@galama-community`，旧版数据请保留。
2. 给当前 Windows 用户配置 `OPENAI_API_KEY`。完全退出 ZCode 后重新启动。模型为 `gpt-6-luna`，需要对应的 OpenAI API 权限及额度。请勿把密钥贴入对话、截图或源码。
3. 双击 `ZCode-Win7.exe`，点「小狐娘」。需要直接打开时运行 `ZCode-Win7.exe --galama`。在「自定义」最下方检查本机密钥的载入状态，发一条消息可实际验证调用。普通 ZCode 项目的模型配置独立。
4. 点右上角「…」可切换和搜索本地对话、管理记忆或暂停后台。右侧「活动」显示进度、确认请求和复核结果。「文件」列出当前对话的交付与仍在内存里的附件。「自定义」里可选形象、浅深色、偏好、免打扰和通知。

### 用一句话开始

| 你可以说 | 会发生什么 |
| --- | --- |
| 帮我打开浏览器。 | 启动本机支持的默认浏览器，不需要填网址。检测到新窗口或已有窗口在前台才报告成功。 |
| 记住，以后项目清单按风险从高到低排。 | 从本轮原话提取偏好。在「记忆」中可以修改、忘记，或者暂停使用。 |
| 把我发的名单整理成 Excel，保留编号前导零。 | 用实际材料生成可回读的 Excel 文件。也能生成 Word 文档和纯文本笔记。 |
| 读这个 HTTPS 页面，找到相关章节并摘录依据。 | 确认具体地址后，在隔离的只读浏览环境中最多读四个同站公开页面，逐字核对引文。不能接管登录状态或提交表单。 |
| 每个工作日上午九点提醒我复盘。 | 提醒保存在本机，可暂停、更改时间和结束。按计划联网查询会额外要求确认。 |
| 持续跟进项目中的进度.md，改动时告诉我区别。 | 先通过「＋」关联项目。确认分析范围后比较前后版本，短时间连续变更会合并。无变更时只在本机检查。 |
| 让 ZCode 读 README.md，整理一份发布核对.md。 | 在单独的工作副本里执行，检查实际文件和任务条件，再独立复核。预览后可按文件确认写回，已有文件先备份。 |

点击「活动」中的工作可以引用它继续。文件预览中的「引用这份文件」将本轮绑定到具体版本。同名旧版不会被新版覆盖。拖放或粘贴 PNG/JPEG，或从「＋」选择文本附件。操作本地 Windows 控件时，在「＋ → 操作电脑」选取一个可读的普通输入框或允许的浏览按钮，确认后执行一次，支持 .NET Framework 3.5 或 4.x。电脑操作有明确范围，不能任意操控所有软件。

![引用旧版交付](docs/screens/reference.png)

### 迷你界面

在「自定义 → 迷你界面」或「… → 显示迷你界面」开启。切到其他 ZCode 页面后，拖动小狐娘换位置，点笔写消息，点铃铛看进展和未读，点形象回到对话。迷你界面复用同一份草稿、附件和任务状态，只在 ZCode 窗口内显示，默认关闭，无语音功能。

![默认托腮](docs/screens/pet-rest.png) ![未读时招手](docs/screens/pet-wave.png)

![其他 ZCode 页面中的迷你界面与真实任务](docs/screens/mini.png)

### 数据与运行边界

- 聊天、任务、记忆、文档和备份保存在 `%LOCALAPPDATA%\Galama\data`。首次启动尝试将旧插件的可读历史、经核对的文档和提醒导入「旧版记录」。旧工作只归档。不会删除原目录、旧聊天或普通 ZCode 历史。
- 对话、交付和记忆可包含私人内容，本机数据库没有另设密码。聊天、相关记忆、主动选择的附件和执行所需文本会发送给 OpenAI。模型、联网、摘要及复核均可能计费。贴入的图像只在本次运行期间提供有限预览，文件名和模型回复会留在记录里。项目文件筛选不能代替你对材料的判断。
- 后台 ZCode 只处理筛选过的本地 UTF-8 文本副本。每个文件上限 1 MiB，项目最多 2,400 个文本文件和 24 MiB。未开放命令执行或整个电脑的任意访问。副本、工具限制和核对流程无法提供操作系统级隔离，请仅选取可信项目。应用修改前请核对预览。原文件已经变化时写回会停止。
- 切换项目或让 ZCode 保持在托盘时可继续处理。完全退出后无法定时唤醒 Windows，下次启动会检查到期提醒。中断的工作保留状态，需手动决定是否重试。

## 构建 Windows 版本

运行目标是 **Windows 7 SP1 x64**，目前是实验性适配。开发机上完成了实际桌面测试和静态兼容性检查，**尚未在 Windows 7 实机或虚拟机上验收**。系统组件要求、短路径解压、未签名程序和社区运行时说明见 [ZCode Win7](https://github.com/guoxiaoyubiase/zcode-win7/tree/f8082bc98bd2c1ba5b3ed5d7ad1ebaa1d49ceab6)。请先用整包内的 `Check.cmd` 检查基础运行时。它不测试小狐娘的在线模型。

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
npm ci
npm run check
npm test
$base = '..\zcode-win7\dist\ZCode-4.0.0-win7.1-x64'
$out = 'dist\ZCode-4.0.0-win7.1-Galama-0.3.0-x64'
python scripts/desktop.py --cache ..\zcode-win7\cache --base $base --out $out
python ..\zcode-win7\tools\verify.py --root $out --zip
```

构建会校验基础版本、归档和 CLI，输出目录必须尚不存在。用户不需要在 Win7 上安装 Node、Python 或 npm。详见[测试与已知限制](docs/testing.md)和[模块边界](docs/architecture.md)。

## 致谢与许可

感谢 [DSH Win7](https://github.com/factfinding/dsh-win7)、[ZCode](https://github.com/zai-org/ZCode)、[MiniMax Code](https://github.com/MiniMax-AI/minimax-code) 和原画设定作者。桌面交互参考 [ChatGPT Dots](https://chatgpt.com/dots/)，编排参考 Bunny。部分检查逻辑直接采用 MiniMax Code 的 MIT 源码。Galama 的新增代码以 [Apache-2.0](LICENSE) 开源，第三方和角色设定归属见 [NOTICE](NOTICE.md)。
