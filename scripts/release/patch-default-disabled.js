// SPDX-License-Identifier: Apache-2.0
'use strict'

const marker = 'ruyisdk.defaultDisabledExtensionsInitialized'

function initializeDefaults(product) {
  const defaults = product.defaultDisabledExtensions
  if (!Array.isArray(defaults) || !defaults.length) {
    return
  }
  const key = 'ruyisdk.defaultDisabledExtensionsInitialized'
  const ids = new Set(defaults.filter(id => typeof id === 'string' && id).map(id => id.toLowerCase()))
  let lastComplete
  const ensure = () => {
    const raw = this.storageService.get(key, 0)
    if (typeof raw === 'string' && raw === lastComplete) {
      return
    }
    let previous
    try {
      previous = JSON.parse(raw)
    } catch { /* Missing or invalid migration record. */ }
    const initialized = new Set(Array.isArray(previous)
      ? previous.filter(id => typeof id === 'string').map(id => id.toLowerCase())
      : [])
    const size = initialized.size
    for (const id of ids) {
      if (!initialized.has(id)) {
        this.globalExtensionEnablementService._addToDisabledExtensions({ id })
        initialized.add(id)
      }
    }
    if (initialized.size !== size) {
      const updated = JSON.stringify([...initialized])
      this.storageService.store(key, updated, 0, 1)
      lastComplete = updated
    } else {
      lastComplete = raw
    }
  }
  ensure()
  return id => ids.has(id.toLowerCase()) && ensure()
}

function patchDefaultDisabledExtensions(source) {
  if (source.includes(marker)) {
    throw new Error('Default-disabled patch already applied')
  }
  function one(label, regex) {
    const matches = [...source.matchAll(regex)]
    if (matches.length !== 1) {
      throw new Error(`Expected one default-disabled ${label} anchor, found ${matches.length}`)
    }
    return matches[0]
  }
  const start = one('constructor', /constructor\(([$\w,]+)\)\{super\(\),this\.storageService=([$\w]+),this\.globalExtensionEnablementService=([$\w]+),(?=this\.contextService=)/g)
  const product = one('product', /this\._chatExtensionId=([$\w]+)\.defaultChatAgent\?\.chatExtensionId\.toLowerCase\(\),this\._sessionsWindowAllowedExtensions=new Set\(\(\1\.sessionsWindowAllowedExtensions\?\?\[\]\)/g)
  const end = one('constructor end', /,this\.ensureChatExtensionInitialDisabledState\(\)\}ensureChatExtensionInitialDisabledState\(\)\{/g)
  const lookup = one('enablement lookup', /\}_computeEnablementState\(([$\w]+),[$\w]+,[$\w]+,([$\w]+)\)\{(?=\2=\2\?\?new Map;let ([$\w]+)=\2\.get\(\1\);if\(\3!==void 0\)return \3;\1\.identifier\.id\.toLowerCase\(\)===this\._chatExtensionId)/g)
  // Pin the synchronous global read/modify/write path, not the Promise-returning workbench wrapper.
  one('synchronous writer', /\}_addToDisabledExtensions\(([$\w]+)\)\{const ([$\w]+)=this\.getDisabledExtensions\(\);return \2\.every\(([$\w]+)=>![$\w]+\(\3,\1\)\)\?\(\2\.push\(\1\),this\._setDisabledExtensions\(\2\),!0\):!1\}/g)
  const params = start[1].split(',')
  if (start.index >= product.index || product.index >= end.index || end.index >= lookup.index || params.at(-1) !== product[1]
    || params[0] !== start[2] || params[1] !== start[3] || source.slice(start.index + 1, end.index).includes('constructor(')) {
    throw new Error('Unexpected default-disabled constructor layout')
  }
  const index = start.index + start[0].length
  const beforeLookup = lookup.index + lookup[0].length
  return source.slice(0, index) + `this._ruyiEnsureDefaultDisabled=(${initializeDefaults}).call(this,${product[1]}),`
    + source.slice(index, beforeLookup) + `this._ruyiEnsureDefaultDisabled?.(${lookup[1]}.identifier.id);` + source.slice(beforeLookup)
}

module.exports = { patchDefaultDisabledExtensions }
