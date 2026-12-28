# galama 来源与致谢

galama 是独立的 ZCode 社区插件。小狐娘为插件里的显示名。项目与下列团队或创作者没有官方隶属关系。

## 代码

- 感谢 **Z.AI 智谱和 ZCode 贡献者**。galama 以 [ZCode v4.0.0 的 Jarvis 设计](https://github.com/zai-org/ZCode/blob/v4.0.0/docs/plugins/extension-host.md) 第 18.3 节和 [Jarvis 扩展宿主示例](https://github.com/zai-org/ZCode/tree/v4.0.0/packages/desktop/test/e2e/fixtures/fs/plugins/plugin-extension-jarvis-host/e2e-ext-jarvis-host)为起点。沿用了应用级入口、独立规划工作区、主会话和视图桥接方式，修改了清单、扩展激活逻辑和视图初始化，另行实现了协调器、队列、检查策略、界面与悬浮窗。这里使用的是公开测试示例和接口设计，未包含完整的 Jarvis 产品。上游代码和本项目的新增代码适用 [Apache License 2.0](LICENSE)。
- 感谢 **MiniMax Code 贡献者**。[Bunny](https://code.minimax.cn/docs/bunny/overview) 的完成条件检查模块取自 [MiniMax Code 的 done-checks.ts](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/review-checks/done-checks.ts)，版本 `83d6ef829e74471eef2ab0adfac9fad361c71967`。随附原始 TypeScript、去除类型和行尾空格并加来源注释的 JavaScript、[MIT 许可](vendor/minimax/LICENSE)及[上游声明](vendor/minimax/NOTICE)。galama 注入自己的受限文件读取器。未打包 MiniMax 客户端、服务或账号。
- 感谢 **factfinding 与 [DSH Win7](https://github.com/factfinding/dsh-win7) 贡献者**公开兼容运行时和[移植经验](https://github.com/factfinding/dsh-win7/blob/main/docs/porting.md)。插件测试使用的 [ZCode Win7 社区版](https://github.com/guoxiaoyubiase/zcode-win7)受益于这些工作。此插件包不附带 Electron、ZCode、DSH 或编译后的悬浮窗程序。
- 动态、提醒和操作预览还参考了 [ChatGPT Dots](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot)、[Meta Muse](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) 和 [Grok Bot](https://docs.grok.com/grok-bot/initiative) 的交互设计。galama 使用用户本地的 ZCode 会话，没有集成这些服务、账号或客户端代码。新增的 Windows 控件助手、文档生成和本机提醒代码按本仓库 Apache 2.0 许可提供。

## 插画与名称

感谢 B 站 **ZipZipPipe** 的 [AI 娘系列](https://www.bilibili.com/opus/1233069202138464289)及[三视图](https://www.bilibili.com/opus/1238267551429951496)。`art/` 内四幅小狐娘插画由 GPT Image 生成，设计参考 GLM 娘。图像随插件提供，用于角色展示。项目的代码许可不授予第三方角色原案、商标或品牌的权利。另行使用图像时请自行核对所需许可。
