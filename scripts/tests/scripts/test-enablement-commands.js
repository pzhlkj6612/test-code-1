// SPDX-License-Identifier: Apache-2.0
'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const vm = require('node:vm')
const { patchExtensionEnablementCommands } = require('../../release/patch-enablement-commands')

// Representative fragments from 1.143.17232, joined at statement boundaries.
const enablementCommandsFixture = [
  'var Ht=xe("extensionService");',
  'class Service{_getUserEnablementState(e){if(this.hasWorkspace){if(this._getWorkspaceEnabledExtensions().filter(t=>xt(t,e))[0])return 13;if(this._getWorkspaceDisabledExtensions().filter(t=>xt(t,e))[0])return 11}return this._isDisabledGlobally(e)?10:12}}',
  'var ra=xe("extensionEnablementService");',
  'Be.registerCommand({id:"workbench.extensions.uninstallExtension",metadata:{description:d(12778,null),args:[{name:d(12779,null),schema:{type:"string"}}]},handler:async(i,e)=>{if(!e)throw new Error(d(12780,null));',
  'let t=i.get(Ml),s=await t.getInstalled(),[n]=s.filter(o=>xt(o.identifier,{id:e}));if(!n)throw new Error(d(12781,null,e));if(n.isBuiltin)throw new Error(d(12782,null,e));try{await t.uninstall(n)}catch(o){throw At(o),o}}});',
  'Be.registerCommand({id:"workbench.extensions.search",metadata:{description:d(12783,null),args:[{name:d(12784,null),schema:{type:"string"}}]},handler:async(i,e="")=>i.get(Yi).openSearch(e)});',
].join('')

module.exports = { enablementCommandsFixture }

function harness() {
  const commands = new Map()
  const same = (a, b) => a.id.toLowerCase() === b.id.toLowerCase()
  const installed = ['Board.Main', 'Board.Dep'].map(id => ({ identifier: { id }, isBuiltin: true }))
  const running = { identifier: { value: 'board.main' } }
  const env = { workspace: true, changes: true, restarts: 0, states: [] }
  const local = installed.map(({ identifier }) => ({ identifier }))
  const services = {
    management: { getInstalled: async () => installed },
    extensionService: {
      extensions: [running],
      canRemoveExtension(e) {
        assert.equal(e, running)
        return false
      },
    },
    workbench: {
      local,
      async updateRunningExtensions() {
        env.restarts++
      },
    },
    extensionEnablementService: {
      setEnablement(targets, state) {
        if (!env.workspace && (state === 11 || state === 13)) {
          throw new Error('No workspace')
        }
        env.states.push(state)
        if ([12, 13].includes(state) && !targets.includes(installed[1])) {
          targets.push(installed[1])
        }
        return targets.map(() => env.changes)
      },
    },
  }
  vm.runInNewContext(patchExtensionEnablementCommands(enablementCommandsFixture), {
    xe: x => x, Ml: 'management', Yi: 'workbench', xt: same, d: () => '',
    Be: { registerCommand: (id, fn) => commands.set(id, fn) },
  })
  env.call = async (name, ...args) => {
    let active = true
    const result = commands.get(`workbench.extensions.${name}`)({ get: (t) => {
      assert.ok(active, 'Service accessor used after first await')
      return services[t]
    } }, ...args)
    active = false
    return JSON.parse(JSON.stringify(await result))
  }
  return Object.assign(env, { local })
}

if (require.main === module) {
  test('patch rejects missing, duplicate, moved or already patched anchors', () => {
    const source = enablementCommandsFixture
    for (const name of ['extensionService', 'extensionEnablementService', 'DisabledGlobally', 'uninstallExtension', 'extensions.search']) {
      assert.throws(() => patchExtensionEnablementCommands(source.replace(name, '_')), /found 0/)
    }
    assert.throws(() => patchExtensionEnablementCommands(source + source), /found 2/)
    assert.throws(() => patchExtensionEnablementCommands(source.replace('});Be.registerCommand', '});other();Be.registerCommand')), /adjacent/)
    assert.throws(() => patchExtensionEnablementCommands(source.replace('10:12', '12:10')), /user enablement states/)
    assert.throws(() => patchExtensionEnablementCommands(patchExtensionEnablementCommands(source)), /already present/)
  })

  test('all four commands batch normalized IDs, include dependencies and report restart needs', async () => {
    const env = harness()
    assert.deepEqual(await env.call('enableExtension', ['BOARD.Main', 'board.main']), { changed: ['Board.Main', 'Board.Dep'], requiresRestart: false })
    env.local[1].runtimeState = { action: 'restartExtensions' }
    assert.deepEqual(await env.call('enableExtensionInWorkspace', 'Board.Main'), { changed: ['Board.Main', 'Board.Dep'], requiresRestart: true })
    assert.deepEqual(await env.call('disableExtensionInWorkspace', 'Board.Main'), { changed: ['Board.Main'], requiresRestart: true })
    assert.equal(env.restarts, 0)
    assert.deepEqual(await env.call('disableExtension', 'Board.Main', { restartExtensionHost: true }), { changed: ['Board.Main'], requiresRestart: true })
    assert.deepEqual(env.states, [12, 13, 11, 10])
    env.changes = false
    // No new changes, but a previous batch still has a pending host restart.
    assert.deepEqual(await env.call('disableExtension', 'Board.Main', { restartExtensionHost: true }), { changed: [], requiresRestart: true })
    env.local[1].runtimeState = undefined
    assert.deepEqual(await env.call('disableExtension', 'Board.Main', { restartExtensionHost: true }), { changed: [], requiresRestart: false })
    assert.equal(env.restarts, 2)
  })

  test('invalid batches never mutate; workspace errors propagate from the native service', async () => {
    const env = harness()
    for (const input of [undefined, '', ' ', [], 2, ['Board.Main', false], ['Board.Main', 'missing']]) {
      await assert.rejects(env.call('disableExtension', input), /extension ID|not installed/i)
    }
    for (const options of [null, true, [], { restartExtensionHost: 'true' }]) {
      await assert.rejects(env.call('enableExtension', 'Board.Main', options), /options/)
    }
    env.workspace = false
    for (const cmd of ['enableExtensionInWorkspace', 'disableExtensionInWorkspace']) {
      await assert.rejects(env.call(cmd, 'Board.Main'), /No workspace/)
    }
    assert.deepEqual(env.states, [])
  })
}
