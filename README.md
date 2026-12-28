# RuyiSDK IDE

English | [简体中文](README.zh-CN.md)

RuyiSDK IDE is a RISC-V development environment based on [VSCodium](https://vscodium.com/). Write and cross-compile code on your computer, transfer it to a development board, and debug it from the editor. You can also run the IDE directly on 64-bit RISC-V Linux.

<img src="image/board-en.webp" width="800" alt="CoreMark source code in RuyiSDK IDE with an active Ruyi virtual environment and Banana Pi BPI-SM10 highlighted in the board picker">

To learn how to use RuyiSDK, see the [RuyiSDK documentation](https://ruyisdk.org/en/).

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
3. For example, type `BPI-SM10` and select **Banana Pi BPI-SM10** (SpacemiT K3). This enables SFTPresso for file transfers and CDT GDB Debug Adapter for remote debugging.

Each workspace remembers one board. Click its name in the status bar to switch boards or choose **Clear Board Selection** to disable its tools for this workspace.

## Development tools

- **Toolchains:** Linux packages include [Ruyi](https://github.com/ruyisdk/ruyi). Open a new integrated terminal and run `ruyi --version` to check it before installing a cross-toolchain.
- **C/C++:** Configure clangd for code completion, diagnostics, and navigation.
- **Remote development:** Use Open Remote - SSH to open a folder on a remote machine.

For build, extension, and release instructions, see [Contributing](CONTRIBUTING.md).
