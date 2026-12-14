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
  const status = vscode.window.createStatusBarItem('workspaceBoards', vscode.StatusBarAlignment.Left, 101)
  status.name = vscode.l10n.t('Workspace Boards')
  const getSelection = () => context.workspaceState.get(selectionKey, [])

  function refreshStatus() {
    if (!vscode.workspace.workspaceFolders?.length) {
      status.text = `$(circuit-board) ${vscode.l10n.t('Boards: Open Folder...')}`
      status.tooltip = vscode.l10n.t('Open a workspace folder before selecting boards.')
      status.command = 'vscode.openFolder'
    } else {
      const selected = getSelection()
      const names = boards.filter(board => selected.includes(board.id)).map(board => board.label)
      let label = vscode.l10n.t('Select Boards')
      if (names.length === 1) {
        label = vscode.l10n.t('Board: {0}', names[0])
      } else if (names.length > 1) {
        label = vscode.l10n.t('Boards: {0} +{1}', names[0], names.length - 1)
      }
      status.text = `$(circuit-board) ${label} $(chevron-down)`
      status.tooltip = names.length
        ? vscode.l10n.t('Change workspace boards (selected: {0})', names.join(', '))
        : vscode.l10n.t('Select workspace boards (none selected)')
      status.command = switchCommand
    }
    status.accessibilityInformation = { label: status.tooltip, role: 'button' }
  }

  let busy = false
  context.subscriptions.push(vscode.commands.registerCommand(switchCommand, async () => {
    if (busy) {
      return
    }
    busy = true
    try {
      if (!vscode.workspace.workspaceFolders?.length) {
        void vscode.window.showInformationMessage(vscode.l10n.t('Open a workspace folder before selecting boards.'))
        return
      }
      const commands = await vscode.commands.getCommands(true)
      if (!commands.includes(enable) || !commands.includes(disable)) {
        void vscode.window.showInformationMessage(vscode.l10n.t('Automatic board switching requires RuyiSDK IDE. Manage workspace extensions in the Extensions view instead.'))
        return
      }

      const previous = getSelection()
      const selected = await vscode.window.showQuickPick(boards.map(board => ({ ...board, picked: previous.includes(board.id) })), {
        canPickMany: true,
        title: vscode.l10n.t('Workspace Boards'),
        placeHolder: vscode.l10n.t('Select workspace boards, or clear all to disable their extensions'),
      })
      if (!selected) {
        return
      }
      const { toDisable, toEnable } = extensionDelta(boards.filter(board => previous.includes(board.id)), selected)
      const batches = [[disable, toDisable], [enable, toEnable]].filter(([, ids]) => ids.length)
      await context.workspaceState.update(selectionKey, selected.map(board => board.id))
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
      void vscode.window.showErrorMessage(vscode.l10n.t('Board switch failed: {0}', String(error)))
    } finally {
      busy = false
      refreshStatus()
    }
  }))
  context.subscriptions.push(status, vscode.workspace.onDidChangeWorkspaceFolders(refreshStatus))
  refreshStatus()
  status.show()
}

module.exports = { activate, extensionDelta }
