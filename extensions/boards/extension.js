// SPDX-License-Identifier: Apache-2.0
'use strict'

const vscode = require('vscode')

const boards = [
  { id: 'canmv-k230', label: 'CanMV K230', extensions: ['kendryte747.canmv-vscode', 'ms-pyright.pyright'] },
  {
    id: 'bpi-sm10',
    label: 'Banana Pi BPI-SM10',
    description: 'SpacemiT K3',
    extensions: ['eclipse-cdt.cdt-gdb-vscode', 'jmwerk.sftpresso'],
  },
]
const selectionKey = 'ruyi.board.selection'
const switchCommand = 'ruyi.board.switch'
const disable = 'workbench.extensions.disableExtensionInWorkspace'
const enable = 'workbench.extensions.enableExtensionInWorkspace'

function extensionDelta(previous, next) {
  const before = new Set(previous.flatMap(board => board.extensions))
  const after = new Set(next.flatMap(board => board.extensions))
  return {
    toDisable: [...before].filter(id => !after.has(id)),
    toEnable: [...after].filter(id => !before.has(id)),
  }
}

function activate(context) {
  // Built-ins normally get translations from the IDE language pack, which omits this extension.
  const fallback = !vscode.l10n.bundle && /^(zh-cn|zh-hans)$/i.test(vscode.env.language)
    ? require('./l10n/bundle.l10n.zh-cn.json')
    : undefined
  const t = (message, ...args) => vscode.l10n.t(fallback?.[message] ?? message, ...args)
  const status = vscode.window.createStatusBarItem('workspaceBoards', vscode.StatusBarAlignment.Left, 101)
  status.name = t('Workspace Boards')
  const getSelection = () => context.workspaceState.get(selectionKey, [])
  const savedBoards = ids => ids.map(id => boards.find(board => board.id === id)).filter(Boolean)

  function refreshStatus() {
    if (!vscode.workspace.workspaceFolders?.length) {
      status.text = `$(circuit-board) ${t('Boards: Open Folder...')}`
      status.tooltip = t('Open a workspace folder before selecting a board.')
      status.command = 'vscode.openFolder'
    } else {
      const [current] = savedBoards(getSelection())
      const label = current ? t('Board: {0}', current.label) : t('Select Board')
      status.text = `$(circuit-board) ${label} $(chevron-down)`
      status.tooltip = current
        ? t('Change workspace board (selected: {0})', current.label)
        : t('Select workspace board (none selected)')
      status.command = switchCommand
    }
    status.accessibilityInformation = { label: status.tooltip, role: 'button' }
  }

  let busy = false
  async function switchBoard(migrate) {
    if (busy) {
      return
    }
    busy = true
    try {
      if (!vscode.workspace.workspaceFolders?.length) {
        void vscode.window.showInformationMessage(t('Open a workspace folder before selecting a board.'))
        return
      }
      const commands = await vscode.commands.getCommands(true)
      if (!commands.includes(enable) || !commands.includes(disable)) {
        void vscode.window.showInformationMessage(t('Automatic board switching requires RuyiSDK IDE. Manage workspace extensions in the Extensions view instead.'))
        return
      }

      const previous = getSelection()
      const before = savedBoards(previous)
      let selected = before[0]
      if (!migrate) {
        const items = boards.map(board => ({ ...board, iconPath: board === selected ? new vscode.ThemeIcon('check') : undefined }))
        if (selected) {
          items.push({
            label: t('Clear Board Selection'),
            description: t('Disable board extensions in this workspace'),
          })
        }
        selected = await vscode.window.showQuickPick(items, {
          canPickMany: false,
          title: t('Workspace Boards'),
          placeHolder: t('Select Board'),
        })
      }
      if (!selected) {
        return
      }
      const next = selected.id ? [selected] : []
      const { toDisable, toEnable } = extensionDelta(before, next)
      const batches = [[disable, toDisable], [enable, toEnable]].filter(([, ids]) => ids.length)
      await context.workspaceState.update(selectionKey, next.map(board => board.id))
      let requiresRestart = false
      let restarting = false
      try {
        for (const [command, ids] of batches) {
          const result = await vscode.commands.executeCommand(command, ids, { restartExtensionHost: false })
          requiresRestart ||= result.requiresRestart
        }
        if (requiresRestart) {
          // Replay the final idempotent batch to flush all pending host changes.
          restarting = true
          await vscode.commands.executeCommand(...batches.at(-1), { restartExtensionHost: true })
        }
      } catch (error) {
        // A successful restart can cancel the response to the outgoing host.
        if (!restarting || error?.name !== 'Canceled') {
          await context.workspaceState.update(selectionKey, previous)
          throw error
        }
      }
    } catch (error) {
      void vscode.window.showErrorMessage(t('Board switch failed: {0}', String(error)))
    } finally {
      busy = false
      refreshStatus()
    }
  }
  context.subscriptions.push(vscode.commands.registerCommand(switchCommand, () => switchBoard(false)))
  context.subscriptions.push(status, vscode.workspace.onDidChangeWorkspaceFolders(refreshStatus))
  refreshStatus()
  status.show()
  if (vscode.workspace.workspaceFolders?.length && savedBoards(getSelection()).length > 1) {
    return switchBoard(true)
  }
}

module.exports = { activate, extensionDelta }
