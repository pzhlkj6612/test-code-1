// SPDX-License-Identifier: Apache-2.0
'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { compileFunction } = require('node:vm')

const dir = path.resolve(__dirname, '../../../extensions/boards')
const manifest = require(path.join(dir, 'package.json'))
const load = compileFunction(fs.readFileSync(path.join(dir, manifest.main), 'utf8'), ['module', 'require'])
const zh = require(path.join(dir, manifest.l10n, 'bundle.l10n.zh-cn.json'))
const enable = 'workbench.extensions.enableExtensionInWorkspace'
const disable = 'workbench.extensions.disableExtensionInWorkspace'
const canmvIds = ['kendryte747.canmv-vscode', 'ms-pyright.pyright']
const sm10Ids = ['eclipse-cdt.cdt-gdb-vscode', 'jmwerk.sftpresso']
const byId = id => items => items.find(item => item.id === id)

function fixture(selection = [], workspaceFolders = [{}], language = 'en') {
  const f = { selection, events: [], picks: 0, commands: [enable, disable], pick: byId('canmv-k230'), result: () => ({ requiresRestart: false }) }
  const status = {
    show() {
      this.visible = true
    },
    dispose() {},
  }
  const api = {
    env: { language },
    ThemeIcon: class {
      constructor(id) {
        this.id = id
      }
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    workspace: {
      workspaceFolders,
      onDidChangeWorkspaceFolders(fn) {
        f.setFolders = (folders) => {
          this.workspaceFolders = folders
          fn()
        }
        return { dispose() {} }
      },
    },
    commands: {
      registerCommand(id, fn) {
        assert.equal(id, 'ruyi.board.switch')
        f.run = fn
        return { dispose() {} }
      },
      getCommands: () => f.commands,
      executeCommand(command, batch, { restartExtensionHost }) {
        f.events.push([command, batch, restartExtensionHost])
        return f.result(restartExtensionHost)
      },
    },
    window: {
      createStatusBarItem(id, alignment) {
        assert.ok(id)
        assert.equal(alignment, api.StatusBarAlignment.Left)
        return status
      },
      showQuickPick(items, options) {
        f.picks++
        assert.equal(options.canPickMany, false)
        return f.pick(items)
      },
      showInformationMessage: msg => f.events.push(['info', msg]),
      showErrorMessage: msg => f.events.push(['error', msg]),
    },
    l10n: { t: (text, ...values) => {
      if (language === 'en') {
        assert.ok(zh[text], `Missing translation: ${text}`)
      }
      return text.replace(/\{(\d+)\}/g, (_, index) => values[index])
    } },
  }
  const mod = { exports: {} }
  load(mod, (id) => {
    if (id === './l10n/bundle.l10n.zh-cn.json') {
      return zh
    }
    assert.equal(id, 'vscode')
    return api
  })
  const subscriptions = []
  f.ready = mod.exports.activate({
    subscriptions,
    workspaceState: {
      get(key) {
        assert.equal(key, 'ruyi.board.selection')
        return f.selection
      },
      update(key, value) {
        assert.equal(key, 'ruyi.board.selection')
        f.events.push(['persist', value])
        f.selection = value
      },
    },
  })
  assert.ok(subscriptions.includes(status))
  return Object.assign(f, { status, extensionDelta: mod.exports.extensionDelta })
}

test('standalone command has English and zh-cn manifest strings', () => {
  assert.equal(`${manifest.publisher}.${manifest.name}`, 'ruyisdk-ide.workspace-boards')
  const [command] = manifest.contributes.commands
  assert.equal(command.command, 'ruyi.board.switch')
  for (const file of ['package.nls.json', 'package.nls.zh-cn.json']) {
    const strings = require(path.join(dir, file))
    for (const key of [command.title, manifest.displayName, manifest.description]) {
      assert.ok(strings[key.slice(1, -1)])
    }
  }
})

test('built-in boards use bundled Chinese when the language pack omits them', () => {
  const f = fixture([], [], 'zh-cn')
  assert.match(f.status.text, /开发板：打开文件夹/)
  f.setFolders([{}])
  assert.match(f.status.text, /选择开发板/)
  const selected = fixture(['bpi-sm10'], [{}], 'zh-Hans')
  assert.match(selected.status.text, /开发板：Banana Pi BPI-SM10/)
})

test('board groups retain shared dependencies and deduplicate commands', () => {
  const group = (...extensions) => ({ extensions })
  assert.deepEqual(fixture().extensionDelta([group('a', 'shared'), group('a')], [group('shared', 'b'), group('b')]), {
    toDisable: ['a'], toEnable: ['b'],
  })
})

test('startup shows the saved board before the picker is opened', () => {
  assert.ok(manifest.activationEvents.includes('onStartupFinished'))
  const f = fixture(['retired-board', 'canmv-k230'])
  assert.equal(f.status.visible, true)
  assert.equal(f.status.command, 'ruyi.board.switch')
  assert.match(f.status.text, /Board: CanMV K230/)
  assert.match(f.status.tooltip, /CanMV K230/)
  assert.deepEqual(f.status.accessibilityInformation, { label: f.status.tooltip, role: 'button' })
  assert.equal(f.picks, 0)
  assert.deepEqual(f.events, [])
})

test('select, reopen and clear, preserving state across a canceled final restart response', async () => {
  const f = fixture()
  assert.match(f.status.text, /Select Board/)
  f.pick = (items) => {
    assert.deepEqual(items.map(item => item.label), ['CanMV K230', 'Banana Pi BPI-SM10'])
    return items[0]
  }
  await f.run()
  assert.deepEqual(f.events.splice(0), [['persist', ['canmv-k230']], [enable, canmvIds, false]])
  assert.match(f.status.text, /Board: CanMV K230/)
  f.pick = (items) => {
    assert.deepEqual(items.map(item => item.label), ['CanMV K230', 'Banana Pi BPI-SM10', 'Clear Board Selection'])
    assert.equal(items[2].description, 'Disable board extensions in this workspace')
    assert.equal(items[0].iconPath.id, 'check')
    return items[2]
  }
  f.result = (restart) => {
    if (restart) {
      throw Object.assign(new Error('Canceled'), { name: 'Canceled' })
    }
    return { requiresRestart: true }
  }
  await f.run()
  assert.deepEqual(f.events, [['persist', []], [disable, canmvIds, false], [disable, canmvIds, true]])
  assert.deepEqual(f.selection, [])
  assert.match(f.status.text, /Select Board/)
})

test('switching boards disables the previous group before enabling its replacement', async () => {
  const f = fixture()
  f.pick = byId('bpi-sm10')
  await f.run()
  assert.deepEqual(f.events.splice(0), [['persist', ['bpi-sm10']], [enable, sm10Ids, false]])
  assert.match(f.status.text, /Board: Banana Pi BPI-SM10/)
  assert.match(f.status.tooltip, /Banana Pi BPI-SM10/)

  f.pick = byId('canmv-k230')
  await f.run()
  assert.deepEqual(f.events, [['persist', ['canmv-k230']], [disable, sm10Ids, false], [enable, canmvIds, false]])
  assert.match(f.status.text, /Board: CanMV K230/)
})

test('startup with one saved board leaves extension enablement unchanged', async () => {
  const f = fixture(['canmv-k230'])
  await f.ready
  assert.deepEqual(f.events, [])
})

test('startup keeps the first supported saved board and disables the others', async () => {
  const f = fixture(['retired-board', 'bpi-sm10', 'canmv-k230'])
  await f.ready
  assert.equal(f.picks, 0)
  assert.deepEqual(f.events, [['persist', ['bpi-sm10']], [disable, canmvIds, false]])
  assert.match(f.status.text, /Board: Banana Pi BPI-SM10/)
})

test('empty window and missing commands leave workspace untouched', async () => {
  const f = fixture([], [])
  assert.equal(f.status.visible, true)
  assert.match(f.status.text, /Open Folder/)
  assert.equal(f.status.command, 'vscode.openFolder')
  await f.run()
  f.setFolders([{}])
  assert.match(f.status.text, /Select Board/)
  assert.equal(f.status.command, 'ruyi.board.switch')
  f.commands = [enable]
  await f.run()
  assert.equal(f.picks, 0)
  assert.deepEqual(f.events.map(([action]) => action), ['info', 'info'])
})

test('overlapping calls open one picker; cancel releases the guard without mutations', async () => {
  const f = fixture(['canmv-k230'])
  const pending = Promise.withResolvers()
  f.pick = () => pending.promise
  const first = f.run()
  await f.run()
  assert.equal(f.picks, 1)
  pending.resolve(undefined)
  await first
  assert.deepEqual(f.events, [])
  assert.match(f.status.text, /Board: CanMV K230/)
  await f.run()
  assert.equal(f.picks, 2)
})

for (const finalRestart of [false, true]) {
  test(`retry after ${finalRestart ? 'final restart failure' : 'ordinary batch cancellation'}`, async () => {
    const f = fixture()
    f.result = (restart) => {
      if (restart === finalRestart) {
        throw Object.assign(new Error('command failed'), { name: finalRestart ? 'Error' : 'Canceled' })
      }
      return { requiresRestart: true }
    }
    await f.run()
    assert.deepEqual(f.selection, [])
    assert.match(f.status.text, /Select Board/)
    assert.match(f.events.at(-1)[1], /Board switch failed: .*command failed/)
    f.events.length = 0
    f.result = () => ({ requiresRestart: false })
    await f.run()
    assert.deepEqual(f.events, [['persist', ['canmv-k230']], [enable, canmvIds, false]])
  })
}
