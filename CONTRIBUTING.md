# Contributing to RuyiSDK IDE

Use Node.js 24.4 or later in the 24.x series. From the repository root, run `npm ci --prefix scripts`, `npm run lint --prefix scripts` and `npm test --prefix scripts`. Sign off commits with `git commit -s`.

RuyiSDK IDE is a lightweight downstream overlay of [VSCodium](https://github.com/VSCodium/vscodium), with RuyiSDK integration.

## VSCodium integration

- RuyiSDK IDE name, icons, and application identity.
- The RuyiSDK extension logo replaces the workbench logos; its monochrome version is used for the empty-window watermark in light, dark, and both high-contrast themes.
- Bundled RuyiSDK light and dark color themes, with neutral editor surfaces, navy selection accents, and warm gold highlights.
- The bundled [RuyiSDK VS Code extension](https://github.com/ruyisdk/ruyisdk-vscode-extension).
- The bundled [ruyi](https://github.com/ruyisdk/ruyi) package manager CLI on Linux (`x64`/`arm64`/`RISC-V64`), detected automatically out of the box.
- The bundled [CanMV extension](https://github.com/kendryte/canmv-vscode-extension), built from pinned source with native backends for every IDE target. A local patch ([patches/kendryte747.canmv-vscode](patches/kendryte747.canmv-vscode)) makes it depend on the bundled open-source [Pyright](https://github.com/microsoft/pyright) extension instead of Pylance, which is unavailable outside Microsoft products. Patched builds are excluded from extension auto-updates.
- The bundled [CDT GDB Debug Adapter](https://github.com/eclipse-cdt-cloud/cdt-gdb-vscode) (EPL-2.0, including [cdt-gdb-adapter](https://github.com/eclipse-cdt-cloud/cdt-gdb-adapter)) and [SFTPresso](https://github.com/jmwerk/SFTPresso) (MIT, building on work by Natizyskunk and liximomo) extensions for remote GDB debugging and SFTP file sync on Linux development boards.
- A home launcher that opens RuyiSDK Home on startup when RuyiSDK is enabled.

- The About dialog displays the RuyiSDK IDE version alongside the upstream VSCodium version (`X.Y.Z (VSCodium N.NNN.NNNNN)`).
- The default startup editor is set to “none,” so the Welcome page does not open automatically. Users can still open it or choose a different startup editor.
- The bundled RuyiSDK dark theme is the default color theme for new profiles; users can choose RuyiSDK Light or another theme, or customize colors in settings.

The editor and most built-in features come from VSCodium. Some secondary UI text may still refer to VS Code or VSCodium; fully replacing it requires a source-build patch.

## Board extensions

Click **Select Board** on the left side of the status bar. In an empty window, click **Boards: Open Folder...** first. Each workspace supports one board at a time. **CanMV K230** enables CanMV and Pyright; **Banana Pi BPI-SM10** (SpacemiT K3) enables CDT GDB Debug Adapter and SFTPresso. Click **Board: \<name\>** to switch boards or choose **Clear Board Selection** to disable the selected board’s extensions in this workspace. Workspaces with multiple saved boards keep the first supported board on startup.

[Cline](https://open-vsx.org/extension/saoudrizwan/claude-dev) is bundled and enabled globally by default, independent of board selection. Configure your model provider in the Cline sidebar before starting a task.

[Open Remote - SSH](https://open-vsx.org/extension/jeanp413/open-remote-ssh) is enabled globally by default, independent of board selection. If an earlier release disabled it in your profile, choose **Enable** (not **Enable (Workspace)**) in the Extensions view.

The same picker is available from the Command Palette as **Ruyi: Select Workspace Board**. It ships as the IDE's [Workspace Boards extension](extensions/boards), independently of the upstream RuyiSDK manager VSIX.

Set `"defaultDisabled": true` on a bundled extension in [config/release.json](config/release.json) to start it disabled in each fresh profile. The IDE applies this default once per ID, before activation. An upgrade initializes newly listed IDs without undoing earlier choices. These extensions remain installed but are excluded from automatic extension updates. Board-managed extensions (CanMV, Pyright, CDT GDB Debug Adapter, and SFTPresso) use this policy; the RuyiSDK management extension does not.

Extensions can call these commands with `vscode.commands.executeCommand(command, extensionIdOrIds, options?)`:

| Command | Scope |
| --- | --- |
| `workbench.extensions.enableExtension` | Enable in the profile |
| `workbench.extensions.disableExtension` | Disable in the profile |
| `workbench.extensions.enableExtensionInWorkspace` | Enable only in the current workspace |
| `workbench.extensions.disableExtensionInWorkspace` | Disable only in the current workspace |

Pass an installed extension ID or a nonempty array of IDs. Matching is case-insensitive. Empty inputs, unknown IDs, and workspace requests from an empty window are errors. A global command updates the profile and clears the current workspace's override, not overrides in other workspaces. Other windows see the updated profile state, but an already-active extension there may need a restart in that window.

The result is `{ changed: string[], requiresRestart: boolean }`. `changed` includes dependencies changed by the workbench. The default `{ restartExtensionHost: false }` persists the change without explicitly restarting the host; `{ restartExtensionHost: true }` asks the workbench to apply pending runtime changes when needed.

When switching boards, persist the selection first. Compute the difference between the old and new **unions** of extension IDs, including shared dependencies. Disable removed IDs, then enable added IDs; skip empty lists. Pass `restartExtensionHost: true` only on the final nonempty call so the workbench can apply pending additions and removals together. If static UI contributions remain, prompt for a window reload instead. Do not silently fall back to profile-wide changes in an empty window.

A restart can cancel the caller's command response even when the switch succeeds. If you need confirmation before restarting, use `restartExtensionHost: false` for every state change, record the results, then repeat the final command with `true` if any result requires a restart. Do not undo confirmed changes if that last response is canceled.

## Packaging

CI packages the following architectures:

- macOS arm64.
- Windows x64/arm64.
- Linux x64/arm64/RISC-V64.

Download packages from GitHub Releases when available; IDE updates are manual. macOS builds are ad-hoc signed, not notarized; Windows executables retain upstream icons and version resources.

The [CI workflow](.github/workflows/ci.yml) uploads packages and their SHA-256 checksums as workflow artifacts.

### Chinese translation credits

`registerBundledTranslations()` in [package-extensions.js](scripts/release/package-extensions.js) copies the bundled extensions' Simplified Chinese strings into a separate language pack, leaving the upstream editor pack unchanged. Packaging appends source credits to the [extension README](extensions/language-pack-zh-cn/README.md) and ships `NOTICE.txt` and `LICENSE.txt` with the supplement.

Before adding or updating a translation source, check its redistribution terms, copyright and notice files, and any local edits. Update `translationSources` and the packaging tests accordingly. CanMV's license is in its extension `LICENSE`, not its manifest. Our Pyright patch also changes its Chinese runtime strings.

### Publishing a release

Releases are manual; pushes and pull requests never publish.

1. Set `releaseVersion` to `X.Y.Z` or `X.Y.Z-beta.N` in [config/release.json](config/release.json), update pinned resources as needed, then merge into the default branch. After bumping a patched source, confirm its patches still apply (`prepare-extensions.js` fails otherwise).
2. In GitHub Actions, select **CI**, choose **Run workflow** on the default branch, and enter the exact configured version without a `v` prefix.

Manual runs reject other branches, mismatched versions, and existing release versions or tags.

The [release script](scripts/release/release.js) generates bilingual installation notes and a component list. GitHub appends automatic release notes comparing the new tag to the highest earlier published stable version, or chooses the base if none exists. Betas are prereleases and do not replace Latest.

### Local scripts

- `node scripts/release/prepare-inputs.js all` prefetches all configured dependencies; use `extensions` or `target <platform> <arch>` to narrow it.
- `node scripts/release/generate-icons.js` generates app icons from [icons/source/icon.png](icons/source/icon.png) into the untracked `icons/generated/` directory (`package.js` and the tests do this automatically).
- Every script under `scripts/release/` prints its usage with `--help`.
- No script reads environment variables. Always use arguments.

### Patching bundled extensions

Source-built extensions are patched Debian-style: `patches/<extension id>/series` lists `NNNN-name.patch` files in apply order, and each patch starts with a [DEP-3](https://dep-team.pages.debian.net/deps/dep3/) header. `prepare-extensions.js` applies them with `git apply` to a copy of the pinned source, marks the build dirty, and excludes it from extension auto-updates.
