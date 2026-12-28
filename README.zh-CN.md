# RuyiSDK IDE

[English](README.md) | 简体中文

RuyiSDK IDE 是一款基于 [VSCodium](https://vscodium.com/) 的 RISC-V 集成开发环境。你可以在电脑上编写并交叉编译程序，上传到开发板运行，再从本地编辑器远程调试。你也可以直接在 64 位 RISC-V Linux 系统上运行 IDE。

<img src="image/board-zh-cn.webp" width="800" alt="RuyiSDK IDE 中打开的 CoreMark 源码，侧栏显示已激活的 Ruyi 虚拟环境，开发板选择器中高亮显示 Banana Pi BPI-SM10">

如需了解 RuyiSDK 的用法，请查阅[我们的文档](https://ruyisdk.org/)。

## 下载安装

前往[最新稳定版发布页](../../releases/latest)，根据**运行 IDE 的电脑**选择安装包。例如，在 x86-64 架构的 Ubuntu 电脑上为 RISC-V 开发板编译程序，应下载 `linux-x64` 包。

| 操作系统 | 架构 | 安装方式 |
| --- | --- | --- |
| Linux | `x64`、`arm64`、`riscv64` | 解压 `.tar.gz` 文件，运行 `ruyisdk-ide`。 |
| Windows | `x64`、`arm64` | 解压 `.zip` 文件后启动应用。 |
| macOS | Apple 芯片（`arm64`） | 打开 `.dmg` 文件，将应用拖入“应用程序”文件夹。 |

每个安装包都有对应的 `.sha256` 校验文件。macOS 版未经 Apple 公证，系统可能会阻止应用启动。IDE 不会自动更新，请手动下载并安装新版本。

## 选择开发板

1. 打开项目文件夹。如果当前是空窗口，点击状态栏中的 **开发板：打开文件夹...**。
2. 点击状态栏中的 **选择开发板**，或在命令面板中运行 **Ruyi: 选择工作区开发板**。
3. 以进迭时空 K3 开发板为例，输入 `BPI-SM10`，选择 **Banana Pi BPI-SM10**。IDE 会启用 SFTPresso 用于文件传输，并启用 CDT GDB Debug Adapter 用于远程调试。

每个工作区会记住一块开发板。点击状态栏中的板名可以切换开发板，也可以选择 **清除开发板选择**，在当前工作区禁用对应工具。

## 开发工具

- **工具链管理**：Linux 版内置 [Ruyi](https://github.com/ruyisdk/ruyi) 包管理器。安装交叉工具链前，在 IDE 中新建终端，运行 `ruyi --version` 确认 Ruyi 可用。
- **C/C++ 开发**：配置 clangd 后，即可使用代码补全、错误诊断和代码导航功能。
- **远程开发**：通过 Open Remote - SSH 打开远程主机上的文件夹。

有关 IDE 构建、扩展适配和版本发布的说明，请参阅[贡献指南（英文）](CONTRIBUTING.md)。
