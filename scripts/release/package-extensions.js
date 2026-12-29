// SPDX-License-Identifier: Apache-2.0
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const AdmZip = require('adm-zip')
const {
  validateDependencyVersion, TARGETS, ROOT, config, writeJson, verifyArchitecture,
  resourceById, resourcePath,
} = require('./package-utils')
const { run } = require('./utils')

function validateExtensions(extensions = config.extensions) {
  if (!Array.isArray(extensions) || extensions.length === 0) {
    throw new Error('Expected nonempty extensions array')
  }
  const ids = new Set()
  for (const extension of extensions) {
    if (!extension || !/^[\w-]+\.[\w-]+$/.test(extension.id || '')) {
      throw new Error('Invalid extension id')
    }
    validateDependencyVersion(extension.version)
    const id = extension.id.toLowerCase()
    if (ids.has(id)) {
      throw new Error(`Duplicate extension id: ${extension.id}`)
    }
    ids.add(id)
    if (extension.defaultDisabled !== undefined && typeof extension.defaultDisabled !== 'boolean') {
      throw new Error(`Expected boolean defaultDisabled for extension ${extension.id}`)
    }
    if (!['build', 'prebuilt'].includes(extension.source)) {
      throw new Error(`Invalid extension source: ${extension.source}`)
    }
    const resource = resourceById(extension.resource)
    if (extension.source === 'build' && (resource.type !== 'git'
      || typeof extension.sourceDirectory !== 'string' || path.isAbsolute(extension.sourceDirectory)
      || extension.sourceDirectory.split(/[\\/]/).includes('..'))) {
      throw new Error(`Invalid source resource for ${extension.id}`)
    }
    if (extension.source === 'prebuilt' && resource.type !== 'file') {
      throw new Error(`Invalid prebuilt resource for ${extension.id}`)
    }
    if (extensionPatches(extension).length > 0 && extension.source !== 'build') {
      throw new Error(`Only source-built extensions can be patched: ${extension.id}`)
    }
  }
  return extensions
}

function defaultDisabledExtensions(extensions = config.extensions) {
  return [...new Set(extensions.filter(entry => entry.defaultDisabled === true).map(entry => entry.id.toLowerCase()))]
}

// Quilt-style series: patches/<extension id>/series lists NNNN-name.patch files in apply order.
function patchSeries(directory) {
  const series = path.join(directory, 'series')
  if (!fs.existsSync(series)) {
    if (fs.existsSync(directory)) {
      throw new Error(`Missing patch series: ${series}`)
    }
    return []
  }
  const names = fs.readFileSync(series, 'utf8').split(/\r?\n/)
    .map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#'))
  if (names.length === 0) {
    throw new Error(`Empty patch series: ${series}`)
  }
  const unique = new Set(names)
  for (const name of names) {
    if (!/^\d{4}-[\w.-]+\.patch$/.test(name)) {
      throw new Error(`Invalid patch name in ${series}: ${name}`)
    }
    if (!fs.statSync(path.join(directory, name), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing patch file: ${path.join(directory, name)}`)
    }
  }
  if (unique.size !== names.length) {
    throw new Error(`Duplicate patch in ${series}`)
  }
  const unlisted = fs.readdirSync(directory).filter(name => name !== 'series' && !unique.has(name))
  if (unlisted.length > 0) {
    throw new Error(`Patch files not listed in ${series}: ${unlisted.join(', ')}`)
  }
  return names.map(name => path.join(directory, name))
}

function extensionPatches(extension) {
  return patchSeries(path.join(ROOT, 'patches', extension.id))
}

function isPatched(extension) {
  return extensionPatches(extension).length > 0
}

function extensionAsset(extension) {
  const resource = resourceById(extension.resource)
  return extension.source === 'prebuilt'
    ? path.basename(resource.path)
    : `${extension.id}-${extension.version}-${resource.commit}.vsix`
}

function verifyExtension(directory, extension) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'))
  if (`${manifest.publisher}.${manifest.name}`.toLowerCase() !== extension.id.toLowerCase()
    || manifest.version !== extension.version) {
    throw new Error(`Unexpected extension identity/version: ${extension.id}`)
  }
}

function buildCanmvExtension(extension, source, output) {
  const resource = resourceById(extension.resource)
  const extensionRoot = path.join(source, extension.sourceDirectory)
  verifyExtension(extensionRoot, extension)

  run('npm', ['ci'], { cwd: extensionRoot })
  run('npm', ['run', 'compile'], { cwd: extensionRoot })

  for (const target of TARGETS) {
    const executable = target.platform === 'win32' ? 'canmv-backend.exe' : 'canmv-backend'
    const backend = path.join(extensionRoot, 'bin', `${target.platform}-${target.arch}`, executable)
    fs.mkdirSync(path.dirname(backend), { recursive: true })
    run('go', ['build', '-mod=readonly', '-trimpath', '-ldflags=-s -w', '-o', backend, './cmd/canmv-backend'], {
      cwd: path.join(source, 'native/go'),
      env: { ...process.env, GOOS: target.platform === 'win32' ? 'windows' : target.platform,
        GOARCH: target.arch === 'x64' ? 'amd64' : target.arch, CGO_ENABLED: '0' },
    })
    verifyArchitecture(backend, target)
    fs.chmodSync(backend, 0o755)
  }

  writeJson(path.join(extensionRoot, 'build-info.json'), {
    version: extension.version, commit: resource.commit, shortCommit: resource.commit.slice(0, 7),
    dirty: isPatched(extension),
  })
  run(process.execPath, [require.resolve('@vscode/vsce/vsce'), 'package', '--no-dependencies', '-o', output], {
    cwd: extensionRoot,
  })
}

function prepareExtensions() {
  if (process.platform !== 'linux') {
    throw new Error('Prepare bundled extensions on a Linux host')
  }
  const extensions = validateExtensions()
  const cache = path.join(ROOT, '.cache/extensions')
  fs.mkdirSync(cache, { recursive: true })

  for (const extension of extensions) {
    const name = extensionAsset(extension)
    const output = path.join(cache, name)

    if (extension.source === 'prebuilt') {
      const resource = resourceById(extension.resource)
      const downloaded = resourcePath(resource)
      if (!fs.existsSync(downloaded)) {
        throw new Error(`Missing downloaded resource: ${resource.id}`)
      }
      if (path.resolve(downloaded) !== path.resolve(output)) {
        fs.copyFileSync(downloaded, output)
      }
    } else {
      using directory = fs.mkdtempDisposableSync(path.join(cache, 'canmv-build-'))
      const source = resourcePath(resourceById(extension.resource))
      if (!fs.existsSync(source)) {
        throw new Error(`Missing workflow-cloned source repository: ${source}`)
      }
      // Build from a copy so patches and build outputs never touch the pinned checkout.
      const copy = path.join(directory.path, 'source')
      fs.cpSync(source, copy, { recursive: true, filter: file => path.basename(file) !== '.git' })
      for (const patch of extensionPatches(extension)) {
        // Without the ceiling, git finds the enclosing repository and silently skips every hunk.
        run('git', ['apply', '--verbose', patch], {
          cwd: copy, env: { ...process.env, GIT_CEILING_DIRECTORIES: directory.path },
        })
      }
      buildCanmvExtension(extension, copy, path.join(directory.path, name))
      fs.renameSync(path.join(directory.path, name), output)
    }
  }
}

// Review redistribution terms before copying translations from another extension.
const translationSources = {
  'RuyiSDK.ruyisdk-vscode-extension': {
    name: 'RuyiSDK', license: 'Apache-2.0',
    url: 'https://github.com/ruyisdk/ruyisdk-vscode-extension',
  },
  'ruyisdk-ide.workspace-boards': {
    name: 'Workspace Boards', license: 'Apache-2.0',
    url: 'https://github.com/ruyisdk/ruyisdk-ide/tree/HEAD/extensions/boards',
  },
  'kendryte747.canmv-vscode': {
    name: 'CanMV', license: 'BSD-2-Clause',
    url: `https://github.com/kendryte/canmv-vscode-extension/tree/${resourceById('canmv-source').commit}/extension`,
    note: 'Copyright (c) 2026, Canaan Bright Sight Co., Ltd. RuyiSDK IDE replaced Pylance with Pyright in four runtime messages.',
  },
}

// A separate contributor keeps our built-in translations when the stock pack is updated.
function registerBundledTranslations(appRoot) {
  const extensions = path.join(appRoot, 'extensions')
  const root = path.join(extensions, 'ruyisdk-ide.language-pack-zh-cn')
  const read = name => JSON.parse(fs.readFileSync(name, 'utf8'))
  const stock = read(path.join(extensions, 'ms-ceintl.vscode-language-pack-zh-hans/package.json'))
  const locale = stock.contributes.localizations.find(entry => entry.languageId === 'zh-cn')
  const translations = []
  const credits = []
  const licenses = new Set()
  fs.mkdirSync(path.join(root, 'translations'), { recursive: true })

  for (const name of fs.globSync('*/package.json', { cwd: extensions }).sort()) {
    const directory = path.join(extensions, path.dirname(name))
    const { publisher, name: extension, version, l10n, license } = read(path.join(extensions, name))
    const id = `${publisher}.${extension}`
    if (!l10n || locale.translations.some(entry => entry.id === id)) {
      continue
    }
    const bundle = path.resolve(directory, l10n, 'bundle.l10n.zh-cn.json')
    if (!bundle.startsWith(directory + path.sep) || !fs.existsSync(bundle)) {
      continue
    }
    const source = translationSources[id]
    if (!source || (license && license !== source.license)) {
      throw new Error(`Review translation licensing for ${id} before packaging`)
    }
    // Workspace Boards uses the same Apache-2.0 text as the RuyiSDK VSIX.
    const licenseDir = id === 'ruyisdk-ide.workspace-boards'
      ? path.join(extensions, 'ruyisdk.ruyisdk-vscode-extension')
      : directory
    const text = fs.readFileSync(path.join(licenseDir, 'LICENSE.txt'), 'utf8')
    if (!text.trim()) {
      throw new Error(`Empty translation license for ${id}`)
    }
    licenses.add(`${source.license}\n\n${text}`)
    // Registering an ID also replaces the scanner's package.nls fallback.
    const contents = { bundle: read(bundle) }
    const nls = path.join(directory, 'package.nls.zh-cn.json')
    if (fs.existsSync(nls)) {
      contents.package = read(nls)
    }
    const relative = `./translations/${path.basename(directory)}.i18n.json`
    const files = [path.relative(directory, bundle).split(path.sep).join('/')]
    if (contents.package) {
      files.push('package.nls.zh-cn.json')
    }
    credits.push([
      `### [${source.name}](${source.url})`,
      `\`${id}\` ${version} (${source.license})`, source.note,
      `Source files: ${files.map(file => `\`${file}\``).join(', ')}.`,
      `Repackaged as \`${relative}\`.`,
    ].filter(Boolean).join('\n\n'))
    writeJson(path.join(root, relative), { contents })
    translations.push({ id, path: relative })
  }
  const readme = fs.readFileSync(path.join(ROOT, 'extensions/language-pack-zh-cn/README.md'), 'utf8')
  const notice = credits.join('\n\n') + '\n'
  fs.writeFileSync(path.join(root, 'README.md'), `${readme}\n${notice}`)
  fs.writeFileSync(path.join(root, 'NOTICE.txt'), notice)
  const terms = [...licenses].join('\n\n')
  fs.writeFileSync(path.join(root, 'LICENSE.txt'), `See NOTICE.txt for the license of each translation source.\n\n${terms}`)
  writeJson(path.join(root, 'package.json'), {
    publisher: 'ruyisdk-ide',
    name: 'language-pack-zh-cn',
    displayName: 'RuyiSDK IDE Simplified Chinese Translations',
    description: 'Provides Simplified Chinese translations copied from bundled extensions at build time. See Details for sources, changes and licenses.',
    license: 'SEE LICENSE IN LICENSE.txt',
    version: config.releaseVersion,
    private: true,
    engines: { vscode: '^1.88.0' },
    categories: ['Language Packs'],
    contributes: { localizations: [{ ...locale, translations }] },
  })
}

function installExtensions(appRoot, build, target, cache = path.join(ROOT, '.cache/extensions')) {
  for (const extension of validateExtensions()) {
    const name = extensionAsset(extension)
    const vsix = path.join(cache, name)
    using temporary = fs.mkdtempDisposableSync(path.join(build, 'vsix-'))
    new AdmZip(vsix).extractAllTo(temporary.path, true)
    const directory = path.join(temporary.path, 'extension')

    verifyExtension(directory, extension)

    if (extension.source === 'build') {
      const resource = resourceById(extension.resource)
      const info = JSON.parse(fs.readFileSync(path.join(directory, 'build-info.json'), 'utf8'))
      if (info.commit !== resource.commit) {
        throw new Error(`Unexpected source commit for ${extension.id}`)
      }
      const backend = path.join(directory, 'bin', `${target.platform}-${target.arch}`,
        target.platform === 'win32' ? 'canmv-backend.exe' : 'canmv-backend')

      verifyArchitecture(backend, target)

      // ZIP extraction does not retain Unix executable permissions.
      if (target.platform !== 'win32') {
        fs.chmodSync(backend, 0o755)
      }
    }

    fs.cpSync(directory, path.join(appRoot, 'extensions', extension.id.toLowerCase()), { recursive: true })
  }
}

module.exports = {
  validateExtensions, defaultDisabledExtensions, patchSeries, isPatched, extensionAsset, verifyExtension, prepareExtensions, installExtensions,
  registerBundledTranslations,
}
