# RuyiSDK IDE

English | [简体中文](README.zh-CN.md)

RuyiSDK IDE is a RISC-V development environment based on [VSCodium](https://vscodium.com/). Write and cross-compile code on your computer, transfer it to a development board, and debug it from the editor. You can also run the IDE directly on 64-bit RISC-V Linux.

## Download and install

Choose a package from the [latest stable release](../../releases/latest) for **the computer running the IDE**, not the target board. For example, use `linux-x64` on an x86-64 Ubuntu computer even when compiling for RISC-V.

| System | Architecture | Installation |
| --- | --- | --- |
| Linux | `x64`, `arm64`, `riscv64` | Extract the `.tar.gz` archive and run `ruyisdk-ide`. |
| Windows | `x64`, `arm64` | Extract the `.zip` archive before launching the application. |
| macOS | Apple silicon (`arm64`) | Open the `.dmg` and drag the app to Applications. |

Each package has a matching `.sha256` file. The macOS app is not notarized and Gatekeeper may block it. Download new versions manually; the IDE does not update itself.

## Select a board

1. Open your project folder. In an empty window, click **Boards: Open Folder...** in the status bar.
2. Click **Select Board** or run **Ruyi: Select Workspace Board** from the Command Palette.
3. Choose a board to enable its tools in this workspace.

![Selecting a development board in the workspace](image/board-en.webp)

| Board | Tools enabled |
| --- | --- |
| Banana Pi BPI-SM10 (SpacemiT K3) | SFTP file transfers with SFTPresso and remote debugging with CDT GDB Debug Adapter |
| CanMV K230 | CanMV development and Python language support with Pyright |

Each workspace remembers one board. Click its name in the status bar to switch boards or choose **Clear Board Selection** to disable its tools for this workspace.

## Development tools

- **Toolchains:** Linux packages include [Ruyi](https://github.com/ruyisdk/ruyi). Open a new integrated terminal and run `ruyi --version` to check it before installing a cross-toolchain.
- **C/C++:** Configure clangd for code completion, diagnostics, and navigation.
- **Remote development:** Use Open Remote - SSH to open a folder on a remote machine.
- **AI assistance:** Configure a model provider in the Cline sidebar before starting a task.

See the [RuyiSDK documentation](https://ruyisdk.org/en/) for more on the SDK. For build, extension, and release instructions, see [Contributing](CONTRIBUTING.md).
