# Win7 社区版的小狐娘头像和项目名

普通安装已经包含小狐娘面板、欢迎图、聊天头像和悬浮窗。ZCode 的[导航图标列表](https://github.com/zai-org/ZCode/blob/v4.0.0/packages/ui/src/extension-slots/components/extensionIcons.ts)只接受预设图标，普通安装会在导航和标签页显示星光。另外，[项目服务](https://github.com/zai-org/ZCode/blob/v4.0.0/packages/services/src/extensions/pluginProjects.ts)默认把插件的英文名用作新建管家项目的名称。

本目录的补丁给 [zcode-win7 4.0.0-win7.1](https://github.com/guoxiaoyubiase/zcode-win7/tree/f8082bc98bd2c1ba5b3ed5d7ad1ebaa1d49ceab6) 构建脚本增加 `--galama` 选项。

- 左侧菜单和标签页用包内的迎接头像，保持原来的尺寸、文字、未读角标和关闭按钮。面板和小窗仍按设置轮换。
- 首次规划时，宿主为 `galama@galama-community` 新建的管家项目默认叫“小狐娘”。其他插件和已有项目不受影响。如果你之前已经创建过名为 galama 的管家项目，可在 ZCode 里手动重命名。
- 插件市场、已安装列表和授权框保留英文名 **galama**，便于确认插件身份。插件标识、数据目录和权限不变。

在现代 Windows 构建机准备社区版的构建依赖，使用独立的源码工作目录。下面的 PowerShell 命令从本项目根目录执行。

```powershell
$galama = (Get-Location).Path
git clone https://github.com/guoxiaoyubiase/zcode-win7.git ..\zcode-win7-fox
Set-Location ..\zcode-win7-fox
git checkout --detach f8082bc98bd2c1ba5b3ed5d7ad1ebaa1d49ceab6
git apply --check "$galama\integration\win7-logo.patch"
git apply "$galama\integration\win7-logo.patch"
python tools/build.py --seven "C:\Program Files\7-Zip\7z.exe" --galama "$galama"
python -m pip install --target cache/python pefile==2024.8.26
python tools/verify.py --ui
```

从新构建的目录里把 `ZCode-Win7.exe` 拖到本项目的 `Install-galama.cmd` 上，重启桌面端。脚本沿用社区版的归档校验和可执行文件资源生成步骤。补丁不安装插件，不改已安装的应用，也不申请任何额外权限。已在 Windows NT 10.0.26300 x64 验证过该构建。
