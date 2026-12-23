// SPDX-License-Identifier: Apache-2.0
'use strict'

const vscode = require('vscode')

const remoteSSH = 'jeanp413.open-remote-ssh'
const boards = [
  { id: 'canmv-k230', label: 'CanMV K230', extensions: ['kendryte747.canmv-vscode', 'ms-pyright.pyright', remoteSSH] },
  {
    id: 'bpi-sm10',
    label: 'Banana Pi BPI-SM10',
    description: 'SpacemiT K3',
    extensions: ['eclipse-cdt.cdt-gdb-vscode', 'jmwerk.sftpresso', remoteSSH],
  },
]
const selectionKey = 'ruyi.board.selection'
const sshInitializedKey = 'ruyi.board.sshInitialized'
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
  const savedBoards = ids => ids.map(id => boards.find(board => board.id === id)).filter(Boolean)

  function refreshStatus() {
    if (!vscode.workspace.workspaceFolders?.length) {
      status.text = `$(circuit-board) ${vscode.l10n.t('Boards: Open Folder...')}`
      status.tooltip = vscode.l10n.t('Open a workspace folder before selecting a board.')
      status.command = 'vscode.openFolder'
    } else {
      const [current] = savedBoards(getSelection())
      const label = current ? vscode.l10n.t('Board: {0}', current.label) : vscode.l10n.t('Select Board')
      status.text = `$(circuit-board) ${label} $(chevron-down)`
      status.tooltip = current
        ? vscode.l10n.t('Change workspace board (selected: {0})', current.label)
        : vscode.l10n.t('Select workspace board (none selected)')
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
        void vscode.window.showInformationMessage(vscode.l10n.t('Open a workspace folder before selecting a board.'))
        return
      }
      const commands = await vscode.commands.getCommands(true)
      if (!commands.includes(enable) || !commands.includes(disable)) {
        void vscode.window.showInformationMessage(vscode.l10n.t('Automatic board switching requires RuyiSDK IDE. Manage workspace extensions in the Extensions view instead.'))
        return
      }

      const previous = getSelection()
      const before = savedBoards(previous)
      let selected = before[0]
      if (!migrate) {
        const items = boards.map(board => ({ ...board, iconPath: board === selected ? new vscode.ThemeIcon('check') : undefined }))
        if (selected) {
          items.push({
            label: vscode.l10n.t('Clear Board Selection'),
            description: vscode.l10n.t('Disable board extensions in this workspace'),
          })
        }
        selected = await vscode.window.showQuickPick(items, {
          canPickMany: false,
          title: vscode.l10n.t('Workspace Boards'),
          placeHolder: vscode.l10n.t('Select Board'),
        })
      }
      if (!selected) {
        return
      }
      const next = selected.id ? [selected] : []
      const { toDisable, toEnable } = extensionDelta(before, next)
      // Older selections predate SSH, so the shared dependency is missing from the delta.
      const initializeSSH = !context.workspaceState.get(sshInitializedKey) && next.length > 0
      if (initializeSSH && before.length) {
        toEnable.push(remoteSSH)
      }
      const batches = [[disable, toDisable], [enable, toEnable]].filter(([, ids]) => ids.length)
      await context.workspaceState.update(selectionKey, next.map(board => board.id))
      let requiresRestart = false
      let restarting = false
      try {
        for (const [command, ids] of batches) {
          const result = await vscode.commands.executeCommand(command, ids, { restartExtensionHost: false })
          requiresRestart ||= result.requiresRestart
        }
        if (initializeSSH) {
          await context.workspaceState.update(sshInitializedKey, true)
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
          if (initializeSSH) {
            await context.workspaceState.update(sshInitializedKey, undefined)
          }
          throw error
        }
      }
    } catch (error) {
      void vscode.window.showErrorMessage(vscode.l10n.t('Board switch failed: {0}', String(error)))
    } finally {
      busy = false
      refreshStatus()
    }
  }
  context.subscriptions.push(vscode.commands.registerCommand(switchCommand, () => switchBoard(false)))
  context.subscriptions.push(status, vscode.workspace.onDidChangeWorkspaceFolders(refreshStatus))
  refreshStatus()
  status.show()
  const saved = savedBoards(getSelection())
  if (vscode.workspace.workspaceFolders?.length && saved.length && (saved.length > 1 || !context.workspaceState.get(sshInitializedKey))) {
    return switchBoard(true)
  }
}

module.exports = { activate, extensionDelta }
