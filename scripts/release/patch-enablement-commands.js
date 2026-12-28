// SPDX-License-Identifier: Apache-2.0
'use strict'

// Serialized into the bundle. All upstream bindings must be passed explicitly.
function register(registry, managementToken, workbenchToken, enablementToken, runtimeToken, same, states) {
  for (const [id, state] of [
    ['workbench.extensions.enableExtension', states.EnabledGlobally],
    ['workbench.extensions.disableExtension', states.DisabledGlobally],
    ['workbench.extensions.enableExtensionInWorkspace', states.EnabledWorkspace],
    ['workbench.extensions.disableExtensionInWorkspace', states.DisabledWorkspace],
  ]) {
    registry.registerCommand(id, async (accessor, input, options = {}) => {
      const ids = new Set()
      for (const value of Array.isArray(input) ? input : [input]) {
        if (typeof value !== 'string' || !value.trim()) {
          throw new Error('Expected a non-empty extension ID')
        }
        ids.add(value.trim().toLowerCase())
      }
      if (!ids.size) {
        throw new Error('Expected at least one extension ID')
      }
      if (!options || typeof options !== 'object' || Array.isArray(options)
        || (options.restartExtensionHost !== undefined && typeof options.restartExtensionHost !== 'boolean')) {
        throw new Error('Expected options with an optional boolean restartExtensionHost')
      }
      const management = accessor.get(managementToken)
      const workbench = accessor.get(workbenchToken)
      const enablement = accessor.get(enablementToken)
      const runtime = accessor.get(runtimeToken)
      const installed = await management.getInstalled()
      const targets = [...ids].map((id) => {
        const extension = installed.find(e => same(e.identifier, { id }))
        if (!extension) {
          throw new Error(`Extension '${id}' is not installed`)
        }
        return extension
      })
      // The service validates workspace scope, appends recursive dependencies to
      // targets, and returns a boolean for each entry of that expanded array.
      const flags = await enablement.setEnablement(targets, state)
      const changed = targets.filter((_, i) => flags[i]).map(e => e.identifier.id)
      const disabling = state === states.DisabledGlobally || state === states.DisabledWorkspace
      const blockedRemoval = disabling && changed.some((id) => {
        const running = runtime.extensions.find(e => same({ id: e.identifier.value, uuid: e.uuid }, { id }))
        return running && !runtime.canRemoveExtension(running)
      })
      const requiresRestart = blockedRemoval || workbench.local.some((e) => {
        const affected = changed.some(id => same(e.identifier, { id }))
        if (!affected && options.restartExtensionHost !== true) {
          return false
        }
        // An explicit restart can flush a previous batch. Window reloads
        // cannot be performed by updateRunningExtensions; only report them.
        const action = e.runtimeState?.action
        return action === 'restartExtensions' || (affected && action === 'reloadWindow')
      })
      if (requiresRestart && options.restartExtensionHost === true) {
        await workbench.updateRunningExtensions()
      }
      return { changed, requiresRestart }
    })
  }
}

function patchExtensionEnablementCommands(source) {
  const ident = '[A-Za-z_$][\\w$]*'
  function one(label, pattern) {
    const matches = [...source.matchAll(new RegExp(pattern, 'g'))]
    if (matches.length !== 1) {
      throw new Error(`Expected one ${label}, found ${matches.length}. Review the upstream workbench bundle.`)
    }
    return matches[0]
  }
  if (/["']workbench\.extensions\.(?:enable|disable)Extension(?:InWorkspace)?["']/.test(source)) {
    throw new Error('Extension enablement command ID already present')
  }
  const metadata = String.raw`metadata:\{description:${ident}\(\d+,null\),args:\[\{name:${ident}\(\d+,null\),schema:\{type:"string"\}\}\]\}`
  const registration = String.raw`(?<registry>${ident})\.registerCommand\(\{id:"workbench\.extensions\.`
  const uninstall = one('uninstallExtension registration', [
    registration, `uninstallExtension",${metadata},`,
    String.raw`handler:async\((?<a>${ident}),(?<id>${ident})\)=>\{if\(!\k<id>\)throw new Error\(${ident}\(\d+,null\)\);`,
    String.raw`let (?<m>${ident})=\k<a>\.get\((?<management>${ident})\),(?<list>${ident})=await \k<m>\.getInstalled\(\),`,
    String.raw`\[(?<ext>${ident})\]=\k<list>\.filter\((?<e>${ident})=>(?<same>${ident})\(\k<e>\.identifier,\{id:\k<id>\}\)\);`,
    String.raw`if\(!\k<ext>\)throw new Error\(${ident}\(\d+,null,\k<id>\)\);`,
    String.raw`if\(\k<ext>\.isBuiltin\)throw new Error\(${ident}\(\d+,null,\k<id>\)\);`,
    String.raw`try\{await \k<m>\.uninstall\(\k<ext>\)\}catch\((?<err>${ident})\)\{throw ${ident}\(\k<err>\),\k<err>\}\}\}\)`,
  ].join(''))
  const search = one('extensions.search registration', [
    registration, `search",${metadata},`,
    String.raw`handler:async\((?<a>${ident}),(?<q>${ident})=""\)=>\k<a>\.get\((?<workbench>${ident})\)\.openSearch\(\k<q>\)\}\);`,
  ].join(''))
  const { registry, management, same } = uninstall.groups
  if (uninstall.index + uninstall[0].length + 1 !== search.index || source[search.index - 1] !== ';' || registry !== search.groups.registry) {
    throw new Error('Expected adjacent uninstallExtension and extensions.search registrations on the same registry')
  }
  const token = name => one(name, String.raw`(?:var |,)(?<token>${ident})=${ident}\("${name}"\)`).groups.token
  const runtime = token('extensionService')
  const enablement = token('extensionEnablementService')
  // VSCodium 1.143 inlines EnablementState. Verify the mapping at its use site.
  one('user enablement states', [
    String.raw`_getUserEnablementState\((?<id>${ident})\)\{if\(this\.hasWorkspace\)\{`,
    String.raw`if\(this\._getWorkspaceEnabledExtensions\(\)\.filter\((?<e>${ident})=>${ident}\(\k<e>,\k<id>\)\)\[0\]\)return 13;`,
    String.raw`if\(this\._getWorkspaceDisabledExtensions\(\)\.filter\((?<d>${ident})=>${ident}\(\k<d>,\k<id>\)\)\[0\]\)return 11\}`,
    String.raw`return this\._isDisabledGlobally\(\k<id>\)\?10:12\}`,
  ].join(''))
  const states = JSON.stringify({ DisabledGlobally: 10, DisabledWorkspace: 11, EnabledGlobally: 12, EnabledWorkspace: 13 })
  const args = [registry, management, search.groups.workbench, enablement, runtime, same, states]
  return source.slice(0, search.index) + `(${register})(${args.join(',')}),` + source.slice(search.index)
}

module.exports = { patchExtensionEnablementCommands }
