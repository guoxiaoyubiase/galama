# Galama 小狐娘

这是由社区维护的 ZCode Desktop 集成功能。感谢以下项目与创作者。本项目与他们没有官方隶属关系。

- 感谢 [Z.AI 与 ZCode 贡献者](https://github.com/zai-org/ZCode/tree/v4.0.0)。旧版借鉴了 Jarvis 扩展机制。本版保留 ZCode 4.0.0 的桌面、菜单、原有项目和命令行执行器，在导航和主视图加入小狐娘。构建脚本为指定的 OpenAI 提供商增加从进程环境读取 API 密钥的支持，随包提供原版 LICENSE、NOTICE.md 及 resources/THIRD-PARTY-NOTICES.md。
- 感谢 [factfinding 和 DSH Win7 贡献者](https://github.com/factfinding/dsh-win7) 公开兼容运行时及移植经验。Galama 沿用 [ZCode Win7 社区版](https://github.com/guoxiaoyubiase/zcode-win7) 的构建输入，增加主视图、预加载通信和单独的快捷方式图标，更新归档校验值。运行时、Chromium 及 ripgrep 保留各自许可。
- 感谢 [MiniMax Code 0.8.5](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967) 公开 Bunny 本地运行时。直接采用部分会话、权限、模型选择、事项、队列、上下文变化、进度、表情、历史检索与分段读取、附件标识、记忆整理触发、首用引导、诊断分类、浏览器标签页状态、定时规则、交付检查、复核状态与重试代码。原件、摘录和生成结果在 [desktop/vendor/minimax](desktop/vendor/minimax)，保留 [MIT 许可](desktop/vendor/minimax/LICENSE)和[原作者说明](desktop/vendor/minimax/NOTICE)。[上游清单](desktop/vendor/minimax/core/sources.json)中的路径相对于该版本的 packages/local-runtime-v2/src/service。另有 done-checks.ts、review-tier.ts、recall-core.ts 和 memory-ledger.ts，后二者在源码中逐段标明出处。
- [生成脚本](scripts/core.mjs)选择使用的 TypeScript 代码，适配 Galama 主会话和记录目录、确认过的附件、设备并发限制与简报标签，移除不使用的宿主依赖并生成 JavaScript。Galama 自行提供数据库适配、Windows 执行、文件取证和模型请求。变更说明见[模块边界](docs/architecture.md)。
- 感谢 [MiG-NJU / MiniSkydive 0.2.1](https://github.com/MiG-NJU/MiniSkydive/blob/6b1879aba6bfd1e5c805eb148313190ae6629417/src/skydive_agent/agent/runtime.py)。节选并修改文字目标替换、暂停、取消、循环检测及任务执行逻辑。保留 [Apache-2.0](desktop/vendor/miniskydive/LICENSE)、[来源与校验值](desktop/vendor/miniskydive/sources.json)和[改动说明](desktop/vendor/miniskydive/runtime.py)。由 [Transcrypt](https://github.com/TranscryptOrg/Transcrypt) 3.9.5 在开发阶段转换。Galama 自行实现本机界面观察、实况、目标授权与执行回读。
- 本地 PDF 文字提取使用 [unpdf 3.1.0](https://github.com/unjs/unpdf) 的 [Mozilla PDF.js](https://github.com/mozilla/pdf.js) 6.5.438 构建。随整包提供 `Galama-PDF-Licenses` 下的 MIT、Apache-2.0 和相关第三方许可。仓库通过锁文件固定版本，未直接收录 PDF.js 的代码。
- 定时规则的下一次执行时间使用 [Croner 9.1.0](https://github.com/Hexagon/croner) 计算。保留 [MIT 许可](desktop/vendor/croner/LICENSE)。构建比对 npm 发行文件和本地副本。
- 感谢 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 和 [dsh-remielle-pet](https://github.com/Shinarin/dsh-remielle-pet) 的桌宠交互思路。小狐娘使用自己的六张原画和 Canvas 2D 分层动画。关节、眨眼、摸头、漫步和状态衔接由 Galama 实现。透明置顶、拖动与大小、工作状态、待办、安静模式、通知跳转和停靠由 Galama 在 ZCode 内实现。参考的实现包括[逐屏工作区](https://github.com/PC2005-cloud/dsh-pet/blob/fa90689bddb238ebfa7009e5296f0045545a9a70/dsh-pet/runtime/electron-helper/desktop-geometry.js)、[缩放处理](https://github.com/PC2005-cloud/dsh-pet/blob/fa90689bddb238ebfa7009e5296f0045545a9a70/dsh-pet/runtime/electron-helper/dpi-linearization.js)和[气泡优先级](https://github.com/PC2005-cloud/dsh-pet/blob/fa90689bddb238ebfa7009e5296f0045545a9a70/dsh-pet/src/client/pet/card/bubble-slots.ts)。未打包这些插件的代码或动画素材。
- [ChatGPT Dots](https://chatgpt.com/dots/) 是窗口布局与交互参考。没有打包 OpenAI 桌面客户端、图像或账号。模型调用使用用户指定的个人 OpenAI API 额度。
- 感谢哔哩哔哩 [ZipZipPipe 的 AI 娘系列](https://www.bilibili.com/opus/1233069202138464289) 和[角色三视图](https://www.bilibili.com/opus/1238267551429951496)。六张小狐娘插画由 GPT Image 生成，设计参考 GLM 娘。代码许可不授予第三方角色原案、商标或品牌的权利。

项目新增代码采用 Apache License 2.0。第三方代码以各自许可为准。
