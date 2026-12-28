# Galama 小狐娘

这是由社区维护的 ZCode Desktop 集成功能。感谢以下项目与创作者。本项目与他们没有官方隶属关系。

- 感谢 [Z.AI 与 ZCode 贡献者](https://github.com/zai-org/ZCode/tree/v4.0.0)。旧版借鉴了 Jarvis 扩展机制。本版保留 ZCode 4.0.0 的桌面、菜单、原有项目和命令行执行器，在导航和主视图加入小狐娘。构建脚本为指定的 OpenAI 提供商增加从进程环境读取 API 密钥的支持，随包提供 原版 LICENSE、NOTICE.md 及 resources/THIRD-PARTY-NOTICES.md。
- 感谢 [factfinding 和 DSH Win7 贡献者](https://github.com/factfinding/dsh-win7) 公开兼容运行时及移植经验。Galama 沿用 [ZCode Win7 社区版](https://github.com/guoxiaoyubiase/zcode-win7) 的构建输入，增加主视图、预加载通信和单独的快捷方式图标，更新归档校验值。运行时、Chromium 及 ripgrep 保留各自许可。
- 感谢 [MiniMax Code](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967) 公开 Bunny 本地运行时。参考了主对话、任务分派、独立验收与记忆管理。直接采用了 [done-checks.ts](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/review-checks/done-checks.ts) 和 [review-tier.ts](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/review-checks/review-tier.ts) 的检查与分级逻辑，源码及去除类型、行尾空格并添加来源注释的 JavaScript 版见 desktop/vendor/minimax，保留原作者 MIT 许可和说明。文件读取由本项目提供。
- [ChatGPT Dots](https://chatgpt.com/dots/) 是窗口布局与交互参考。没有打包 OpenAI 桌面客户端、图像或账号。模型调用使用用户指定的个人 OpenAI API 额度。
- 感谢哔哩哔哩 [ZipZipPipe 的 AI 娘系列](https://www.bilibili.com/opus/1233069202138464289) 和[角色三视图](https://www.bilibili.com/opus/1238267551429951496)。六张小狐娘插画由 GPT Image 生成，设计参考 GLM 娘。代码许可不授予第三方角色原案、商标或品牌的权利。

项目新增代码采用 Apache License 2.0。第三方代码以各自许可为准。
