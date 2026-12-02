// SPDX-License-Identifier: Apache-2.0
'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const vm = require('node:vm')
const { patchDefaultDisabledExtensions: patch } = require('../../release/patch-default-disabled')

// Reduced from the pinned desktop bundle. probe() stands for the earliest startup consumer.
const defaultDisabledFixture = `
class FixtureGlobal {
getDisabledExtensions(){return this.read()}_addToDisabledExtensions(e){const t=this.getDisabledExtensions();return t.every(s=>!At(s,e))?(t.push(e),this._setDisabledExtensions(t),!0):!1}
}
class FixtureWorkbench extends Object {
constructor(e,t,s,k){super(),this.storageService=e,this.globalExtensionEnablementService=t,this.contextService=s,s.probe(),this._chatExtensionId=k.defaultChatAgent?.chatExtensionId.toLowerCase(),this._sessionsWindowAllowedExtensions=new Set((k.sessionsWindowAllowedExtensions??[]).map(W=>W.toLowerCase())),this.ensureChatExtensionInitialDisabledState()}ensureChatExtensionInitialDisabledState(){}
_getUserEnablementState(e){return this.contextService.state(e)}_computeEnablementState(e,t,s,n){n=n??new Map;let o=n.get(e);if(o!==void 0)return o;e.identifier.id.toLowerCase()===this._chatExtensionId&&this.ensureChatExtensionInitialDisabledState(),o=this._getUserEnablementState(e.identifier);return o}
}
`
module.exports = { defaultDisabledFixture }

if (require.main === module) {
  test('disabled identifiers and profile marker are visible synchronously, once per ID', () => {
    const key = 'ruyisdk.defaultDisabledExtensionsInitialized'
    let record = '{bad json'
    let disabled = [{ id: 'Already.Disabled', uuid: 'existing' }]
    let writes = 0
    const storage = {
      get(k, scope) {
        assert.equal(k, key)
        assert.equal(scope, 0)
        return record
      },
      store(k, value, scope, target) {
        assert.deepEqual([k, scope, target], [key, 0, 1])
        record = value
        writes++
      },
    }
    const [Global, Workbench] = vm.runInNewContext(patch(defaultDisabledFixture) + '[FixtureGlobal,FixtureWorkbench]', {
      At: (a, b) => a.id.toLowerCase() === b.id.toLowerCase(),
    })
    const global = new Global()
    global.read = () => structuredClone(disabled)
    global._setDisabledExtensions = (value) => {
      disabled = structuredClone(value)
    }
    const boot = (ids, probe) => new Workbench(storage, global, { probe }, { defaultDisabledExtensions: ids })
    boot([], () => assert.equal(writes, 0))
    boot(['already.disabled', 'Board.One', 'board.ONE'], () => {
      assert.deepEqual(disabled, [{ id: 'Already.Disabled', uuid: 'existing' }, { id: 'board.one' }])
      assert.deepEqual(JSON.parse(record), ['already.disabled', 'board.one'])
    })
    disabled.pop() // User re-enabled board.one.
    boot(['board.one'], () => assert.equal(writes, 1))
    boot(['board.one', 'board.two'], () => {
      assert.equal(writes, 2)
      assert.deepEqual(disabled.map(x => x.id), ['Already.Disabled', 'board.two'])
      assert.deepEqual(JSON.parse(record), ['already.disabled', 'board.one', 'board.two'])
    })
    global._setDisabledExtensions = () => {
      throw new Error('failed write')
    }
    assert.throws(() => boot(['board.three'], assert.fail), /failed write/)
    assert.equal(writes, 2)
  })

  test('first board lookup initializes switched profile on the same service', () => {
    let reads = 0
    let parses = 0
    const [Global, Workbench] = vm.runInNewContext(patch(defaultDisabledFixture) + '[FixtureGlobal,FixtureWorkbench]', {
      At: (a, b) => a.id === b.id,
      JSON: {
        stringify: JSON.stringify,
        parse(raw) {
          parses++
          return JSON.parse(raw)
        },
      },
    })
    const original = { disabled: [] }
    let profile = original
    const global = new Global()
    global.read = () => structuredClone(profile.disabled)
    global._setDisabledExtensions = (value) => {
      profile.disabled = structuredClone(value)
    }
    const service = new Workbench({
      get() {
        reads++
        return profile.record
      },
      store(_key, raw) {
        profile.record = raw
      },
    }, global, {
      probe() {}, state: ({ id }) => profile.disabled.some(item => item.id === id.toLowerCase()),
    }, { defaultDisabledExtensions: ['board.one', 'board.two'] })
    const lookup = id => service._computeEnablementState({ identifier: { id } })
    original.disabled = [] // User enabled both boards in the original profile.
    profile = { disabled: [] }
    assert.equal(lookup('other.ext'), false)
    assert.equal(reads, 1)
    assert.equal(lookup('Board.One'), true)
    assert.equal(lookup('board.two'), true)
    assert.equal(parses, 2)
    assert.deepEqual(JSON.parse(profile.record), ['board.one', 'board.two'])
    profile = original
    assert.equal(lookup('board.one'), false)
    assert.equal(parses, 2)
  })

  test('rejects absent, ambiguous, mismatched and already-patched bundle anchors', () => {
    for (const anchor of ['this.globalExtensionEnablementService=', 'this._chatExtensionId=',
      'this.ensureChatExtensionInitialDisabledState()', '}_addToDisabledExtensions(', '}_computeEnablementState(']) {
      assert.throws(() => patch(defaultDisabledFixture.replace(anchor, 'changed')), /anchor, found 0/)
    }
    assert.throws(() => patch(defaultDisabledFixture.repeat(2)), /anchor, found 2/)
    assert.throws(() => patch(defaultDisabledFixture.replace('t,s,k)', 't,s,z)')), /constructor layout/)
    assert.throws(() => patch(patch(defaultDisabledFixture)), /already applied/)
  })
}
