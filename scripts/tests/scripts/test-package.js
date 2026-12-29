// SPDX-License-Identifier: Apache-2.0
'use strict'
const localeFixture = require('./locale-fixture')

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const http = require('node:http')
const { once } = require('node:events')
const { spawnSync } = require('node:child_process')
const test = require('node:test')
const AdmZip = require('adm-zip')
const simplePlist = require('simple-plist')
const {
  TARGETS, targetFor, validateVersion, resourceForTarget, resourceById, resourcePath,
  validateResources, validateRuyi, ruyiForTarget, archiveRoot, outputAsset,
  parseChecksum, macExecutable, verifyArchitecture,
} = require('../../release/package-utils')
const { createArchive } = require('../../release/package')
const { sha256 } = require('../../release/utils')
const {
  validateExtensions, defaultDisabledExtensions, patchSeries, isPatched, extensionAsset, verifyExtension, installExtensions,
  registerBundledTranslations,
} = require('../../release/package-extensions')
const { RUYI_DIR, patchProduct, replaceLauncher, installRuyi, overlay, rebrand } = require('../../release/package-branding')
const { RUYI_PATH_MODULE, RUYI_PATH_SOURCE } = require('../../release/patch-startup-default')
const { OUT_DIR: ICONS_DIR, generateIcons } = require('../../release/generate-icons')
const { validateReleaseRequest, check, verifyArtifacts, releaseNotes } = require('../../release/release')
const { download, clone } = require('../../release/prepare-inputs')
const config = require('../../../config/release.json')
const { defaultDisabledFixture } = require('./test-default-disabled')
const { enablementCommandsFixture } = require('./test-enablement-commands')
const metadata = require('../../../config/product-overrides.json')

const RELEASE_DIR = path.resolve(__dirname, '../../release')

function nativeHeader(target) {
  const bytes = Buffer.alloc(128)
  if (target.platform === 'linux') {
    Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]).copy(bytes)
    bytes.writeUInt16LE({ x64: 62, arm64: 183, riscv64: 243 }[target.arch], 18)
  } else if (target.platform === 'win32') {
    bytes.write('MZ')
    bytes.writeUInt32LE(64, 60)
    bytes.writeUInt32LE(0x00004550, 64)
    bytes.writeUInt16LE({ x64: 0x8664, arm64: 0xaa64 }[target.arch], 68)
  } else {
    bytes.writeUInt32LE(0xfeedfacf, 0)
    bytes.writeUInt32LE(0x0100000c, 4)
  }
  return bytes
}

test('pinned resources and extension resource references are provider-neutral', () => {
  assert.deepEqual(validateExtensions().map(extension => extension.id), [
    'kendryte747.canmv-vscode', 'RuyiSDK.ruyisdk-vscode-extension', 'ms-pyright.pyright',
    'MS-CEINTL.vscode-language-pack-zh-hans', 'llvm-vs-code-extensions.vscode-clangd',
    'eclipse-cdt.cdt-gdb-vscode', 'jmwerk.sftpresso',
    'jeanp413.open-remote-ssh', 'saoudrizwan.claude-dev',
  ])
  assert.equal(validateResources().length, 18)
  assert.equal(validateRuyi().version, config.ruyi.version)
  const [source, prebuilt] = config.extensions
  for (const defaultDisabled of [true, false, undefined]) {
    assert.doesNotThrow(() => validateExtensions([{ ...prebuilt, defaultDisabled }]))
  }
  for (const defaultDisabled of ['true', 1, null]) {
    assert.throws(() => validateExtensions([{ ...prebuilt, defaultDisabled }]), /boolean defaultDisabled/)
  }
  assert.deepEqual(defaultDisabledExtensions([source, { ...source, id: source.id.toUpperCase() }, prebuilt]), [source.id])
  assert.equal(resourceById(source.resource).type, 'git')
  assert.match(extensionAsset(source), new RegExp(resourceById(source.resource).commit))
  assert.equal(resourceById(prebuilt.resource).type, 'file')
  assert.equal(extensionAsset(prebuilt), path.basename(resourceById(prebuilt.resource).path))
  assert.equal(isPatched(source), true)
  assert.equal(isPatched(prebuilt), false)
  for (const entries of [
    null, [], [{ ...source, id: '../extension' }],
    [{ ...source, version: '../1.0.0' }], [{ ...source, resource: 'missing' }],
    [{ ...source, source: 'unknown' }], [{ ...prebuilt, resource: source.resource }],
    [source, { ...source, id: source.id.toUpperCase() }],
    [{ ...prebuilt, id: source.id, version: source.version }],
  ]) {
    assert.throws(() => validateExtensions(entries), /extension|version|source|commit|checksum/i)
  }
  for (const ruyiConfig of [
    null, [], { ...config.ruyi, version: 'v0.54.0' }, { ...config.ruyi, targets: [] },
    { ...config.ruyi, targets: [null] },
    { ...config.ruyi, targets: [{ platform: 'linux', arch: 'armhf', resource: 'ruyi-linux-x64' }] },
    { ...config.ruyi, targets: [config.ruyi.targets[0], config.ruyi.targets[0]] },
    { ...config.ruyi, targets: [{ platform: 'linux', arch: 'x64', resource: 'missing' }] },
    { ...config.ruyi, targets: [{ platform: 'linux', arch: 'x64', resource: source.resource }] },
  ]) {
    assert.throws(() => validateRuyi(ruyiConfig), /ruyi|version|target|resource/i)
  }
  assert.throws(() => validateResources([{ ...config.resources[0], sha256: 'invalid' }]), /checksum/i)
  assert.throws(() => resourcePath({ path: '../outside' }), /escapes workspace/)
})

test('resource downloader verifies file hashes after fetching and removes mismatches', async (t) => {
  const content = Buffer.from('downloaded resource')
  const server = http.createServer((_request, response) => response.end(content))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const root = path.resolve(__dirname, '../../..')
  // The download must stay inside the workspace because resourcePath() rejects outside paths.
  fs.mkdirSync(path.join(root, '.cache'), { recursive: true })
  using directory = fs.mkdtempDisposableSync(path.join(root, '.cache/test-resource-download-'))
  const file = path.join(directory.path, 'resource.bin')
  const destination = path.relative(root, file)
  const resource = {
    id: 'download-test',
    type: 'file',
    url: `http://127.0.0.1:${server.address().port}/resource`,
    path: destination,
    sha256: crypto.createHash('sha256').update(content).digest('hex'),
  }
  await download(resource)
  assert.deepEqual(fs.readFileSync(file), content)
  fs.rmSync(file)
  await assert.rejects(download({ ...resource, sha256: '0'.repeat(64) }), /Checksum mismatch/)
  assert.deepEqual(fs.readdirSync(directory.path), [])
})

test('resource preparer clones and checks out the configured commit', () => {
  using remoteDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-clone-remote-'))
  const remote = remoteDirectory.path
  // The checkout must stay inside the workspace because resourcePath() rejects outside paths.
  const root = path.resolve(__dirname, '../../..')
  fs.mkdirSync(path.join(root, '.cache'), { recursive: true })
  using localDirectory = fs.mkdtempDisposableSync(path.join(root, '.cache/test-resource-clone-'))
  const local = path.join(localDirectory.path, 'checkout')
  const git = (args, options = {}) => {
    const result = spawnSync('git', args, { encoding: 'utf8', ...options })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  git(['init', remote])
  fs.writeFileSync(path.join(remote, 'input.txt'), 'pinned input')
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'add', '.'], { cwd: remote })
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'initial'], { cwd: remote })
  const commit = git(['rev-parse', 'HEAD'], { cwd: remote })
  clone({ id: 'test-repository', type: 'git', url: remote, commit, path: path.relative(root, local) })
  assert.equal(git(['rev-parse', 'HEAD'], { cwd: local }), commit)
  assert.equal(fs.readFileSync(path.join(local, 'input.txt'), 'utf8'), 'pinned input')
})

test('patch series follow the quilt layout and list every patch in order', () => {
  using rootDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-patch-series-'))
  const directory = rootDirectory.path
  assert.deepEqual(patchSeries(path.join(directory, 'absent')), [])
  const write = (name, content = '') => fs.writeFileSync(path.join(directory, name), content)
  assert.throws(() => patchSeries(directory), /Missing patch series/)
  write('series', '# comment\n\n')
  assert.throws(() => patchSeries(directory), /Empty patch series/)
  write('0002-second.patch')
  write('0001-first.patch')
  write('series', '0002-second.patch\n0001-first.patch\n')
  assert.deepEqual(patchSeries(directory),
    [path.join(directory, '0002-second.patch'), path.join(directory, '0001-first.patch')])
  for (const [series, error] of [
    ['0001-first.patch\n', /not listed/], ['0001-first.patch\n0001-first.patch\n0002-second.patch\n', /Duplicate/],
    ['0003-missing.patch\n', /Missing patch file/], ['first.patch\n', /Invalid patch name/],
    ['../0001-outside.patch\n', /Invalid patch name/], ['0001-first.patch -p0\n', /Invalid patch name/],
  ]) {
    write('series', series)
    assert.throws(() => patchSeries(directory), error)
  }
})

test('extension identity and version checks apply to both input types', () => {
  using directoryDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-extension-'))
  const directory = directoryDirectory.path
  for (const extension of config.extensions) {
    const [publisher, name] = extension.id.split('.')
    const manifest = { publisher, name, version: extension.version }
    const file = path.join(directory, 'package.json')
    fs.writeFileSync(file, JSON.stringify(manifest))
    verifyExtension(directory, extension)
    for (const patch of [{ publisher: 'wrong' }, { name: 'wrong' }, { version: '0.0.0' }]) {
      fs.writeFileSync(file, JSON.stringify({ ...manifest, ...patch }))
      assert.throws(() => verifyExtension(directory, extension), /identity\/version/)
    }
  }
})

test('the Chinese supplement preserves exact IDs and manifest strings without changing the stock pack', () => {
  using app = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-translations-'))
  const extensions = path.join(app.path, 'extensions')
  const stock = path.join(extensions, 'ms-ceintl.vscode-language-pack-zh-hans')
  const pack = path.join(extensions, 'ruyisdk-ide.language-pack-zh-cn')
  const existing = { id: 'vscode', path: './translations/main.i18n.json' }
  fs.mkdirSync(stock, { recursive: true })
  const original = JSON.stringify({
    contributes: { localizations: [{ languageId: 'zh-cn', translations: [existing] }] },
  })
  fs.writeFileSync(path.join(stock, 'package.json'), original)
  const boards = path.join(extensions, 'ruyisdk-ide.workspace-boards')
  fs.cpSync(path.join(__dirname, '../../../extensions/boards'), boards, { recursive: true })
  const addSource = (publisher, name, terms) => {
    const directory = path.join(extensions, `${publisher}.${name}`.toLowerCase())
    fs.mkdirSync(path.join(directory, 'messages'), { recursive: true })
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ publisher, name, version: '1.2.3', l10n: './messages' }))
    fs.writeFileSync(path.join(directory, 'messages/bundle.l10n.zh-cn.json'), JSON.stringify({ Build: 'translated' }))
    fs.writeFileSync(path.join(directory, 'LICENSE.txt'), terms)
    return directory
  }
  addSource('RuyiSDK', 'ruyisdk-vscode-extension', 'Apache license text')
  const canmv = addSource('kendryte747', 'canmv-vscode', 'BSD copyright, conditions and disclaimer')

  registerBundledTranslations(app.path)
  registerBundledTranslations(app.path)
  assert.equal(fs.readFileSync(path.join(stock, 'package.json'), 'utf8'), original)
  const manifest = require(path.join(pack, 'package.json'))
  assert.equal(`${manifest.publisher}.${manifest.name}`, path.basename(pack))
  assert.equal(manifest.license, 'SEE LICENSE IN LICENSE.txt')
  assert.match(manifest.description, /copied from bundled extensions/)
  const notice = fs.readFileSync(path.join(pack, 'NOTICE.txt'), 'utf8')
  const terms = fs.readFileSync(path.join(pack, 'LICENSE.txt'), 'utf8')
  assert.ok(fs.readFileSync(path.join(pack, 'README.md'), 'utf8').includes(notice))
  assert.match(notice, /`kendryte747.canmv-vscode` 1.2.3 \(BSD-2-Clause\)/)
  assert.match(notice, /Canaan Bright Sight/)
  assert.match(notice, /Pylance with Pyright/)
  assert.match(notice, /`RuyiSDK.ruyisdk-vscode-extension` 1.2.3 \(Apache-2.0\)/)
  assert.match(notice, /`ruyisdk-ide.workspace-boards` .*\(Apache-2.0\)/)
  assert.ok(notice.includes('messages/bundle.l10n.zh-cn.json'))
  assert.ok(notice.includes('package.nls.zh-cn.json'))
  assert.ok(terms.includes('BSD copyright, conditions and disclaimer'))
  assert.equal(terms.match(/Apache license text/g).length, 1)
  const [locale] = manifest.contributes.localizations
  assert.equal(locale.languageId, 'zh-cn')
  assert.equal(locale.translations.length, 3)
  const [, board, runtime] = locale.translations
  assert.equal(runtime.id, 'RuyiSDK.ruyisdk-vscode-extension')
  assert.deepEqual(require(path.join(pack, runtime.path)).contents, { bundle: { Build: 'translated' } })
  assert.equal(board.id, 'ruyisdk-ide.workspace-boards')
  assert.deepEqual(require(path.join(pack, board.path)).contents, {
    package: require(path.join(boards, 'package.nls.zh-cn.json')),
    bundle: require(path.join(boards, 'l10n/bundle.l10n.zh-cn.json')),
  })

  fs.writeFileSync(path.join(canmv, 'LICENSE.txt'), '')
  assert.throws(() => registerBundledTranslations(app.path), /Empty translation license for kendryte747/)
  addSource('Example', 'runtime', 'Unknown terms')
  assert.throws(() => registerBundledTranslations(app.path), /Review translation licensing for Example.runtime/)
})

test('Chinese startup refreshes stale bundled paths without dropping extra translations or locales', async () => {
  using app = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-locale-'))
  const pack = path.join(app.path, 'extensions/ms-ceintl.vscode-language-pack-zh-hans')
  const supplement = path.join(app.path, 'extensions/ruyisdk-ide.language-pack-zh-cn')
  const helper = path.join(app.path, 'out/ruyisdk-locale.mjs')
  fs.mkdirSync(path.dirname(helper))
  fs.copyFileSync(path.join(RELEASE_DIR, 'ruyisdk-locale.mjs'), helper)
  const { withBundledChinese } = require(helper)
  const writePack = (directory, translations) => {
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
      version: '1.0.0', contributes: { localizations: [{ languageId: 'zh-cn', translations }] },
    }))
  }
  writePack(pack, [{ id: 'vscode', path: './main.json' }])
  writePack(supplement, [])
  const fresh = await withBundledChinese(undefined, 'zh-cn')
  assert.deepEqual(fresh['zh-cn'].translations, { vscode: path.join(fs.realpathSync(pack), 'main.json') })
  writePack(supplement, [{ id: 'Example.runtime', path: './runtime.json' }])
  const updated = await withBundledChinese(fresh, 'zh-cn')
  assert.notEqual(updated['zh-cn'].hash, fresh['zh-cn'].hash)
  const runtime = path.join(fs.realpathSync(supplement), 'runtime.json')
  assert.equal(updated['zh-cn'].translations['Example.runtime'], runtime)
  const cached = { 'zh-cn': { label: 'Chinese', translations: { vscode: 'old', user: 'extra' } }, 'fr': {} }
  assert.equal(await withBundledChinese(cached, 'en'), cached)
  const merged = await withBundledChinese(cached, 'zh-cn')
  assert.equal(merged.fr, cached.fr)
  assert.equal(merged['zh-cn'].label, 'Chinese')
  assert.deepEqual(merged['zh-cn'].translations, { ...updated['zh-cn'].translations, user: 'extra' })
  assert.equal(cached['zh-cn'].translations.vscode, 'old')

  const userPack = path.join(app.path, 'installed.json')
  fs.writeFileSync(userPack, '{}')
  const upgraded = { 'zh-cn': {
    extensions: [{ extensionIdentifier: { id: 'MS-CEINTL.vscode-language-pack-zh-hans' }, version: '1.1.0' }],
    translations: { 'vscode': userPack, 'Example.runtime': 'stale' },
  } }
  const result = await withBundledChinese(upgraded, 'zh-cn')
  assert.deepEqual(result['zh-cn'].translations, { 'vscode': userPack, 'Example.runtime': runtime })
  fs.rmSync(userPack)
  assert.deepEqual((await withBundledChinese(upgraded, 'zh-cn'))['zh-cn'].translations, updated['zh-cn'].translations)
})

test('both VSIX inputs install on every target with verified backends and executable permissions', () => {
  using rootDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-install-extensions-'))
  const root = rootDirectory.path
  const cache = path.join(root, 'cache')
  fs.mkdirSync(cache)
  const source = config.extensions.find(extension => extension.source === 'build')
  const sourceCommit = resourceById(source.resource).commit
  const directories = new Map()
  function pack(extension) {
    const zip = new AdmZip()
    zip.addLocalFolder(path.join(directories.get(extension), 'extension'), 'extension')
    fs.writeFileSync(path.join(cache, extensionAsset(extension)), zip.toBuffer())
  }
  for (const extension of config.extensions) {
    const directory = path.join(root, extension.id, 'extension')
    directories.set(extension, path.dirname(directory))
    fs.mkdirSync(directory, { recursive: true })
    const [publisher, name] = extension.id.split('.')
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ publisher, name, version: extension.version }))
    if (extension.source === 'build') {
      fs.writeFileSync(path.join(directory, 'build-info.json'), JSON.stringify({ commit: sourceCommit }))
      for (const target of TARGETS) {
        const backend = path.join(directory, 'bin', `${target.platform}-${target.arch}`,
          target.platform === 'win32' ? 'canmv-backend.exe' : 'canmv-backend')
        fs.mkdirSync(path.dirname(backend), { recursive: true })
        fs.writeFileSync(backend, nativeHeader(target), { mode: 0o644 })
      }
    }
    pack(extension)
  }
  for (const target of TARGETS) {
    const build = path.join(root, `${target.platform}-${target.arch}`)
    fs.mkdirSync(build)
    installExtensions(build, build, target, cache)
    for (const extension of config.extensions) {
      verifyExtension(path.join(build, 'extensions', extension.id.toLowerCase()), extension)
    }
    if (target.platform !== 'win32' && process.platform !== 'win32') {
      const backend = path.join(build, 'extensions', source.id, 'bin',
        `${target.platform}-${target.arch}`, 'canmv-backend')
      assert.equal(fs.statSync(backend).mode & 0o777, 0o755)
    }
  }
  const target = targetFor('linux', 'riscv64')
  const sourceDirectory = path.join(directories.get(source), 'extension')
  fs.writeFileSync(path.join(sourceDirectory, 'build-info.json'), JSON.stringify({ commit: 'wrong' }))
  pack(source)
  assert.throws(() => installExtensions(root, root, target, cache), /Unexpected source commit/)
  fs.writeFileSync(path.join(sourceDirectory, 'build-info.json'), JSON.stringify({ commit: sourceCommit }))
  const backend = path.join(sourceDirectory, 'bin/linux-riscv64/canmv-backend')
  fs.writeFileSync(backend, nativeHeader(targetFor('linux', 'x64')))
  pack(source)
  assert.throws(() => installExtensions(root, root, target, cache), /does not match linux-riscv64/)
  fs.rmSync(backend)
  pack(source)
  assert.throws(() => installExtensions(root, root, target, cache), /ENOENT/)
  assert.equal(fs.readdirSync(root).some(name => name.startsWith('vsix-')), false)
})

test('release matrix maps all six targets to configured file resources', () => {
  assert.deepEqual(TARGETS.map(t => `${t.platform}-${t.arch}.${t.format}`), [
    'darwin-arm64.dmg', 'win32-x64.zip', 'win32-arm64.zip',
    'linux-arm64.tar.gz', 'linux-x64.tar.gz', 'linux-riscv64.tar.gz',
  ])
  assert.throws(() => targetFor('linux', 'armhf'), /Unsupported target/)
  assert.equal(config.resources.filter(resource =>
    resource.type === 'file' && resource.platform && resource.arch).length, TARGETS.length)
  for (const target of TARGETS) {
    const input = resourceForTarget(target)
    assert.equal(path.basename(input.path).endsWith('.tar.gz'), target.platform === 'linux')
    assert.match(input.sha256, /^[a-f0-9]{64}$/)
    assert.equal(resourcePath(input), path.resolve(path.join(__dirname, '../../..'), input.path))
    assert.equal(archiveRoot(target, '1.2.3-beta.1'), `ruyisdk-ide-${target.platform}-${target.arch}-1.2.3-beta.1`)
    assert.ok(outputAsset(target, '1.2.3-beta.1').includes('1.2.3-beta.1'))
  }
  assert.equal(outputAsset(TARGETS[0], '1.2.3'), 'ruyisdk-ide-darwin-arm64-1.2.3-unsigned.dmg')
})

test('release versions must be stable or numbered betas', () => {
  for (const value of ['1.2.3', '0.0.0-beta.0', '0.3.2799-beta.12']) {
    assert.equal(validateVersion(value), value)
  }
  for (const value of ['', '../1.2.3', '--draft', 'v1.2.3', '1.2.3;echo', '1.2.3\n', undefined,
    '01.2.3', '1.02.3', '1.2.03', '1.2.3-beta', '1.2.3-beta.01', '1.2.3-beta.x', '1.2.3-beta.1.2',
    '1.2.3-rc.1', '1.2.3-ruyi.1', '1.2.3+build', '1.2.3-BETA.1']) {
    assert.throws(() => validateVersion(value), /Invalid release version/)
  }
})

test('checksum files must contain one valid hash for the requested asset', () => {
  const hash = 'a'.repeat(64)
  for (const text of [hash, `${hash}  base.zip\n`, `${hash.toUpperCase()} *base.zip\r\n`, `${hash}  ./base.zip`]) {
    assert.equal(parseChecksum(text, 'base.zip'), hash)
  }
  for (const text of ['', '1234', `${hash}  other.zip`, `${hash}\n${hash}`]) {
    assert.throws(() => parseChecksum(text, 'base.zip'), /checksum/i)
  }
})

test('product identity is isolated without losing licenses, remote downloads or extension updates', () => {
  const product = {
    builtInExtensionsEnabledWithAutoUpdates: ['existing', 'RuyiSDK.ruyisdk-vscode-extension', 'MS-PYRIGHT.Pyright'],
    updateUrl: 'https://upstream.invalid/update',
    win32x64AppId: 'upstream-installer-id',
    win32arm64UserAppId: 'upstream-user-installer-id',
    licenseUrl: 'https://upstream.invalid/LICENSE',
    serverDownloadUrlTemplate: 'https://upstream.invalid/server',
    serverApplicationName: 'codium-server',
    checksums: { file: 'hash' },
  }
  const result = patchProduct(product)
  assert.equal(result.nameShort, 'RuyiSDK IDE')
  assert.equal(result.applicationName, 'ruyisdk-ide')
  assert.equal(result.win32AppUserModelId, metadata.win32AppUserModelId)
  assert.equal(result.darwinBundleIdentifier, metadata.darwinBundleIdentifier)
  assert.equal(result.updateUrl, undefined)
  assert.equal(result.win32x64AppId, undefined)
  assert.equal(result.win32arm64UserAppId, undefined)
  assert.equal(result.licenseUrl, 'https://upstream.invalid/LICENSE')
  assert.equal(result.serverDownloadUrlTemplate, 'https://upstream.invalid/server')
  assert.equal(result.serverApplicationName, 'codium-server')
  assert.equal(result.serverDataFolderName, '.ruyisdk-ide-server')
  assert.deepEqual(result.checksums, { file: 'hash' })
  assert.deepEqual(result.builtInExtensionsEnabledWithAutoUpdates,
    ['existing', 'RuyiSDK.ruyisdk-vscode-extension', 'MS-CEINTL.vscode-language-pack-zh-hans',
      'llvm-vs-code-extensions.vscode-clangd', 'jeanp413.open-remote-ssh', 'saoudrizwan.claude-dev'])
  assert.deepEqual(result.defaultDisabledExtensions, [
    'kendryte747.canmv-vscode', 'ms-pyright.pyright', 'eclipse-cdt.cdt-gdb-vscode', 'jmwerk.sftpresso',
  ])
  assert.throws(() => patchProduct({}), /Expected builtInExtensions/)
})

test('Linux and Windows CLI wrappers point at the renamed binary and preserve arguments', () => {
  assert.equal(replaceLauncher('ELECTRON="$VSCODE_PATH/codium"\nwhich -a \'codium\'\n"$ELECTRON" "$@"', 'linux'),
    'ELECTRON="$VSCODE_PATH/ruyisdk-ide"\nwhich -a \'ruyisdk-ide\'\n"$ELECTRON" "$@"')
  assert.equal(replaceLauncher('"%~dp0..\\VSCodium.exe" %*\r\n', 'win32'), '"%~dp0..\\ruyisdk-ide.exe" %*\r\n')
  assert.equal(replaceLauncher('APP_NAME="codium"\nNAME="VSCodium"\nSERVERDATAFOLDER=".vscodium-server"\nELECTRON="$VSCODE_PATH/$NAME.exe"\n', 'win32'),
    'APP_NAME="ruyisdk-ide"\nNAME="ruyisdk-ide"\nSERVERDATAFOLDER=".ruyisdk-ide-server"\nELECTRON="$VSCODE_PATH/$NAME.exe"\n')
  assert.throws(() => replaceLauncher('changed upstream', 'linux'), /launcher changed/)
  assert.throws(() => replaceLauncher('changed upstream', 'win32'), /launcher changed/)
})

test('bundled ruyi installs into a dedicated directory only on Linux targets with verified ELF architecture', () => {
  using rootDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-install-cli-'))
  const root = rootDirectory.path
  for (const target of TARGETS) {
    const app = path.join(root, `${target.platform}-${target.arch}`)
    fs.mkdirSync(app)
    if (target.platform !== 'linux') {
      assert.equal(ruyiForTarget(target), undefined)
      assert.equal(installRuyi(app, target), false)
      assert.equal(fs.existsSync(path.join(app, RUYI_DIR)), false)
      continue
    }
    assert.equal(ruyiForTarget(target).id, `ruyi-linux-${target.arch}`)
    const binary = path.join(root, `source-${target.arch}`)
    fs.writeFileSync(binary, nativeHeader(target), { mode: 0o644 })
    assert.equal(installRuyi(app, target, binary), true)
    assert.equal(fs.existsSync(path.join(app, 'bin/ruyi')), false)
    assert.deepEqual(fs.readdirSync(path.join(app, RUYI_DIR)), ['ruyi'])
    const installed = path.join(app, RUYI_DIR, 'ruyi')
    verifyArchitecture(installed, target)
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(installed).mode & 0o777, 0o755)
    }
    const wrongArch = target.arch === 'x64' ? targetFor('linux', 'riscv64') : targetFor('linux', 'x64')
    fs.writeFileSync(binary, nativeHeader(wrongArch))
    assert.throws(() => installRuyi(app, target, binary), /does not match/)
    assert.throws(() => installRuyi(app, target, path.join(root, 'missing')), /Missing downloaded resource/)
  }
})

test('native binary headers match every requested architecture', () => {
  using rootDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-native-headers-'))
  const root = rootDirectory.path
  for (const target of TARGETS) {
    const file = path.join(root, `${target.platform}-${target.arch}`)
    fs.writeFileSync(file, nativeHeader(target))
    verifyArchitecture(file, target)
    fs.writeFileSync(file, Buffer.alloc(128))
    assert.throws(() => verifyArchitecture(file, target), /does not match/)
    fs.writeFileSync(file, 'truncated')
    assert.throws(() => verifyArchitecture(file, target), /Truncated/)
  }
})

test('macOS executable is resolved from Info.plist rather than assumed to be Electron', () => {
  using appDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-mac-app-'))
  const app = appDirectory.path
  const contents = path.join(app, 'Contents')
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true })
  const plist = path.join(contents, 'Info.plist')
  for (const name of ['VSCodium', 'Electron', 'RuyiSDK IDE']) {
    fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>${name}</string></dict></plist>`)
    const executable = path.join(contents, 'MacOS', name)
    const bytes = Buffer.alloc(64)
    bytes.writeUInt32LE(0xfeedfacf, 0)
    bytes.writeUInt32LE(0x0100000c, 4)
    fs.writeFileSync(executable, bytes)
    assert.equal(macExecutable(app), executable)
    verifyArchitecture(macExecutable(app), targetFor('darwin', 'arm64'))
  }
  for (const name of ['', '.', '..', '../Electron', 'dir/Electron', 'dir\\Electron']) {
    fs.writeFileSync(plist, `<plist version="1.0"><dict><key>CFBundleExecutable</key><string>${name}</string></dict></plist>`)
    assert.throws(() => macExecutable(app), /Invalid CFBundleExecutable/)
  }
  fs.writeFileSync(plist, '<plist version="1.0"><dict></dict></plist>')
  assert.throws(() => macExecutable(app), /Cannot read CFBundleExecutable/)
  fs.writeFileSync(plist, `<plist version="1.0"><dict><key>Nested</key><dict>
<key>CFBundleExecutable</key><string>Nested</string></dict></dict></plist>`)
  assert.throws(() => macExecutable(app), /Cannot read CFBundleExecutable/)
  fs.writeFileSync(plist, `<plist version="1.0"><dict><key>Nested</key><dict>
<key>CFBundleExecutable</key><string>Nested</string></dict>
<key>CFBundleExecutable</key><string>A &amp; B&#x21;</string></dict></plist>`)
  assert.equal(macExecutable(app), path.join(contents, 'MacOS', 'A & B!'))
  simplePlist.writeBinaryFileSync(plist, { CFBundleExecutable: 'Binary' })
  assert.equal(macExecutable(app), path.join(contents, 'MacOS', 'Binary'))
  fs.writeFileSync(plist, '<plist version="1.0"><dict><key>CFBundleExecutable</key><integer>1</integer></dict></plist>')
  assert.throws(() => macExecutable(app), /Invalid CFBundleExecutable/)
  fs.writeFileSync(plist, 'invalid plist')
  assert.throws(() => macExecutable(app), /Cannot read CFBundleExecutable/)
})

test('shared overlay patches integrity and bundles the home launcher for all platforms', () => {
  using rootDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-overlay-'))
  const root = rootDirectory.path
  const iconNames = ['code-icon.svg', 'vscode-icon.svg',
    'letterpress-light.svg', 'letterpress-dark.svg', 'letterpress-hcLight.svg', 'letterpress-hcDark.svg']
  generateIcons()
  const icon = fs.readFileSync(path.join(ICONS_DIR, 'workbench-icon.svg'), 'utf8')
  const letterpressIcon = fs.readFileSync(path.join(ICONS_DIR, 'letterpress-icon.svg'), 'utf8')
  const embeddedIcon = /href="data:image\/png;base64,([^"]+)"/.exec(icon)
  assert.ok(embeddedIcon, 'workbench logo must embed the RuyiSDK icon')
  assert.deepEqual(Buffer.from(embeddedIcon[1], 'base64'),
    fs.readFileSync(path.resolve(__dirname, '../../../icons/source/icon.png')))
  assert.match(letterpressIcon, /<feColorMatrix type="saturate" values="0"\/>/,
    'letterpress watermark must be monochrome')
  assert.match(letterpressIcon, /<image opacity="0\.35" filter="url\(#monochrome\)"/,
    'letterpress watermark must remain subtle')
  for (const target of TARGETS) {
    const app = path.join(root, `${target.platform}-${target.arch}`)
    fs.mkdirSync(path.join(app, 'out/vs/workbench'), { recursive: true })
    fs.mkdirSync(path.join(app, 'out/media'), { recursive: true })
    fs.mkdirSync(path.join(app, 'resources/linux'), { recursive: true })
    for (const name of iconNames) {
      fs.writeFileSync(path.join(app, 'out/media', name), '<svg>upstream logo</svg>')
    }
    const source = '"workbench.startupEditor":{type:"string",default:"welcomePage"};let t=i.version;i.target?t=`${t} (${i.target} setup)`:i.darwinUniversalAssetId&&(t=`${t} (Universal)`);'
      + defaultDisabledFixture + enablementCommandsFixture
    const bootstrap = 'globalThis._VSCODE_FILE_ROOT=import.meta.dirname;var D=void 0;'
    const main = `${bootstrap}${localeFixture}function NI(t,$){delete $.XDG_RUNTIME_DIR,t.trace("getUnixShellEnvironment#result",$)}`
    const workbench = 'vs/workbench/workbench.desktop.main.js'
    fs.writeFileSync(path.join(app, 'out', workbench), source)
    fs.writeFileSync(path.join(app, 'out/bootstrap-fork.js'), bootstrap)
    fs.writeFileSync(path.join(app, 'out/cli.js'), bootstrap)
    fs.writeFileSync(path.join(app, 'out/mainImpl.js'), main)
    const hash = crypto.createHash('sha256').update(source).digest('base64').replace(/=+$/, '')
    fs.writeFileSync(path.join(app, 'product.json'), JSON.stringify({
      checksums: { [workbench]: hash }, builtInExtensionsEnabledWithAutoUpdates: [],
    }))
    fs.writeFileSync(path.join(app, 'package.json'), '{"name":"VSCodium"}')
    overlay(app, target)
    const product = JSON.parse(fs.readFileSync(path.join(app, 'product.json'), 'utf8'))
    assert.equal(product.nameShort, metadata.productName)
    assert.notEqual(product.checksums[workbench], hash)
    const patchedWorkbench = fs.readFileSync(path.join(app, 'out', workbench), 'utf8')
    assert.match(patchedWorkbench, /default:"none"/)
    assert.match(patchedWorkbench, /ruyisdk\.defaultDisabledExtensionsInitialized/)
    assert.equal(product.checksums[workbench], crypto.createHash('sha256').update(patchedWorkbench).digest('base64').replace(/=+$/, ''))
    assert.ok(patchedWorkbench.includes(`\`${config.releaseVersion} (VSCodium \${i.version})\``))
    assert.equal(
      fs.readFileSync(path.join(app, 'out', RUYI_PATH_MODULE), 'utf8'),
      fs.readFileSync(RUYI_PATH_SOURCE, 'utf8'),
    )
    for (const file of ['bootstrap-fork.js', 'cli.js', 'mainImpl.js']) {
      assert.match(fs.readFileSync(path.join(app, 'out', file), 'utf8'), /_RUYISDK_APPEND_RUYI_PATH/)
    }
    assert.equal(JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')).name, 'RuyiSDK IDE')
    assert.ok(fs.existsSync(path.join(app, 'extensions/ruyisdk-ide.home-launcher/extension.js')))
    const boardsRoot = path.join(app, 'extensions/ruyisdk-ide.workspace-boards')
    const boards = JSON.parse(fs.readFileSync(path.join(boardsRoot, 'package.json'), 'utf8'))
    assert.ok(boards.contributes.commands.some(({ command }) => command === 'ruyi.board.switch'))
    assert.ok(fs.statSync(path.join(boardsRoot, boards.main)).isFile())
    const themeRoot = path.join(app, 'extensions/ruyisdk-ide.ruyisdk-theme')
    const themeExtension = JSON.parse(fs.readFileSync(path.join(themeRoot, 'package.json'), 'utf8'))
    assert.equal(themeExtension.contributes.configurationDefaults['workbench.colorTheme'], 'RuyiSDK Dark')
    for (const [label, file, type, background, focus] of [
      ['RuyiSDK Dark', 'ruyisdk-dark-color-theme.json', 'dark', '#101820', '#E6B85C'],
      ['RuyiSDK Light', 'ruyisdk-light-color-theme.json', 'light', '#F7F8FA', '#9A6A12'],
    ]) {
      const contribution = themeExtension.contributes.themes.find(theme => theme.label === label)
      assert.ok(contribution, `${label} must be contributed`)
      assert.equal(contribution.uiTheme, type === 'dark' ? 'vs-dark' : 'vs')
      const themePath = path.join(themeRoot, 'themes', file)
      assert.ok(fs.existsSync(themePath))
      const theme = JSON.parse(fs.readFileSync(themePath, 'utf8'))
      assert.equal(theme.type, type)
      assert.equal(theme.colors['editor.background'], background)
      assert.equal(theme.colors.focusBorder, focus)
    }
    for (const name of iconNames) {
      const expectedIcon = name.startsWith('letterpress-') ? letterpressIcon : icon
      assert.equal(fs.readFileSync(path.join(app, 'out/media', name), 'utf8'), expectedIcon,
        `${target.platform}-${target.arch}: ${name} must use the correct RuyiSDK artwork`)
    }
  }
})

test('Linux rebrand preserves executable mode and supplies the desktop entry', () => {
  using appDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-rebrand-linux-'))
  const app = appDirectory.path
  fs.mkdirSync(path.join(app, 'bin'))
  fs.writeFileSync(path.join(app, 'codium'), 'binary', { mode: 0o755 })
  fs.writeFileSync(path.join(app, 'bin/codium'), '#!/bin/sh\n"$VSCODE_PATH/codium" "$@"', { mode: 0o755 })
  rebrand(app, path.join(app, 'resources/app'), targetFor('linux', 'x64'))
  assert.ok(fs.existsSync(path.join(app, 'ruyisdk-ide')))
  assert.equal(fs.statSync(path.join(app, 'bin/ruyisdk-ide')).mode & 0o111, process.platform === 'win32' ? 0 : 0o111)
  assert.match(fs.readFileSync(path.join(app, 'ruyisdk-ide.desktop'), 'utf8'), /Name=RuyiSDK IDE/)
})

test('Windows rebrand renames both CLI wrappers and the executable', () => {
  using appDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-rebrand-win32-'))
  const app = appDirectory.path
  fs.mkdirSync(path.join(app, 'bin'))
  fs.writeFileSync(path.join(app, 'VSCodium.exe'), 'binary')
  for (const suffix of ['', '.cmd']) {
    fs.writeFileSync(path.join(app, `bin/codium${suffix}`), '"../VSCodium.exe"')
  }
  rebrand(app, path.join(app, 'resources/app'), targetFor('win32', 'arm64'))
  assert.ok(fs.existsSync(path.join(app, 'ruyisdk-ide.exe')))
  for (const suffix of ['', '.cmd']) {
    assert.equal(fs.readFileSync(path.join(app, `bin/ruyisdk-ide${suffix}`), 'utf8'), '"../ruyisdk-ide.exe"')
  }
})

test('Linux and Windows archives wrap files inside a versioned top-level directory', () => {
  using workDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-archive-layout-'))
  const work = workDirectory.path
  const version = '1.2.3'

  const winTarget = targetFor('win32', 'x64')
  const winRoot = archiveRoot(winTarget, version)
  const winExtracted = path.join(work, winRoot)
  fs.mkdirSync(path.join(winExtracted, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(winExtracted, 'ruyisdk-ide.exe'), 'exe')
  fs.writeFileSync(path.join(winExtracted, 'bin/ruyisdk-ide.cmd'), 'cmd')
  const zipFile = path.join(work, outputAsset(winTarget, version))
  createArchive(winExtracted, zipFile, winTarget, version)
  const zipUnpacked = path.join(work, 'unpacked-win32')
  new AdmZip(zipFile).extractAllTo(zipUnpacked, true)
  assert.deepEqual(fs.readdirSync(zipUnpacked), [winRoot])
  assert.equal(fs.readFileSync(path.join(zipUnpacked, winRoot, 'ruyisdk-ide.exe'), 'utf8'), 'exe')
  assert.equal(fs.readFileSync(path.join(zipUnpacked, winRoot, 'bin/ruyisdk-ide.cmd'), 'utf8'), 'cmd')

  if (process.platform !== 'win32') {
    const linuxTarget = targetFor('linux', 'x64')
    const linuxRoot = archiveRoot(linuxTarget, version)
    const linuxExtracted = path.join(work, linuxRoot)
    fs.mkdirSync(path.join(linuxExtracted, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(linuxExtracted, 'ruyisdk-ide'), 'elf')
    fs.writeFileSync(path.join(linuxExtracted, 'bin/ruyisdk-ide'), 'sh')
    const tarFile = path.join(work, outputAsset(linuxTarget, version))
    createArchive(linuxExtracted, tarFile, linuxTarget, version)
    const tarUnpacked = path.join(work, 'unpacked-linux')
    fs.mkdirSync(tarUnpacked)
    const untar = spawnSync('tar', ['-xzf', tarFile, '-C', tarUnpacked], { encoding: 'utf8' })
    assert.equal(untar.status, 0, untar.stderr)
    assert.deepEqual(fs.readdirSync(tarUnpacked), [linuxRoot])
    assert.equal(fs.readFileSync(path.join(tarUnpacked, linuxRoot, 'ruyisdk-ide'), 'utf8'), 'elf')
    assert.equal(fs.readFileSync(path.join(tarUnpacked, linuxRoot, 'bin/ruyisdk-ide'), 'utf8'), 'sh')
  }
})

test('publication requires all nonempty packages with matching portable checksums', async () => {
  using directoryDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-release-assets-'))
  const directory = directoryDirectory.path
  const version = config.releaseVersion
  for (const target of TARGETS) {
    const name = outputAsset(target, version)
    const file = path.join(directory, name)
    fs.writeFileSync(file, `${target.platform}-${target.arch}`)
    fs.writeFileSync(`${file}.sha256`, `${await sha256(file)}  ${name}\n`)
  }
  assert.equal((await verifyArtifacts(directory)).length, 12)
  const name = outputAsset(TARGETS[0], version)
  fs.writeFileSync(path.join(directory, name), 'corrupted')
  await assert.rejects(verifyArtifacts(directory), /checksum mismatch/)
  fs.rmSync(path.join(directory, name))
  await assert.rejects(verifyArtifacts(directory), /Expected packages and checksums/)
})

test('manual releases require the default branch and the exact configured version', () => {
  assert.doesNotThrow(() => validateReleaseRequest('refs/heads/master', config.releaseVersion, 'master'))
  assert.doesNotThrow(() => validateReleaseRequest('refs/heads/main', config.releaseVersion, 'main'))
  for (const ref of ['refs/heads/feature', 'refs/heads/main', 'refs/tags/master', 'refs/tags/0.1.6', '', undefined]) {
    assert.throws(() => validateReleaseRequest(ref, config.releaseVersion, 'master'), /default branch master/)
  }
  for (const defaultBranch of ['', undefined]) {
    assert.throws(() => validateReleaseRequest('refs/heads/master', config.releaseVersion, defaultBranch),
      /Default branch is required/)
  }
  for (const version of ['', undefined, `v${config.releaseVersion}`, '../version']) {
    assert.throws(() => validateReleaseRequest('refs/heads/master', version, 'master'), /Invalid release version/)
  }
  assert.throws(() => validateReleaseRequest('refs/heads/master', '9999.0.0', 'master'), /does not match/)
})

test('release preflight reads saved release state without network access', () => {
  const state = { releaseExists: false, tagExists: false }
  assert.deepEqual(check(state), { include: TARGETS })
  assert.throws(() => check({ ...state, releaseExists: true }), /already exists/)
  assert.throws(() => check({ ...state, tagExists: true }), /already exists/)
  assert.throws(() => check({}), /Invalid release state/)
  using directoryDirectory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ruyi-release-state-'))
  const directory = directoryDirectory.path
  const metadataFile = path.join(directory, 'release-state.json')
  const outputFile = path.join(directory, 'output')
  fs.writeFileSync(metadataFile, JSON.stringify(state))
  const result = spawnSync(process.execPath, [
    path.join(RELEASE_DIR, 'release.js'), 'check', metadataFile, outputFile,
  ], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(outputFile, 'utf8'), `matrix=${JSON.stringify({ include: TARGETS })}\n`)
})

test('release notes warn only beta users and leave the generated changelog outside details', () => {
  const stable = releaseNotes('1.2.3')
  const beta = releaseNotes('1.2.3-beta.2')
  assert.doesNotMatch(stable, /测试版|Pre-release/)
  assert.match(beta, /^> \*\*测试版 \/ Pre-release\*\*/)
  for (const notes of [stable, beta]) {
    assert.match(notes, /## 安装说明.*## Installation notes.*<details>.*组件版本 \/ Component versions.*<\/details>$/s)
  }
})

test('release notes describe configured extensions without network access', () => {
  const notes = releaseNotes()
  assert.ok(notes.includes(`RuyiSDK IDE ${config.releaseVersion}`))
  assert.ok(notes.includes(`VSCodium ${config.baseVersion}`))
  for (const extension of config.extensions) {
    assert.ok(notes.includes(`${extension.id} ${extension.version}`))
    if (extension.source === 'build') {
      assert.ok(notes.includes(resourceById(extension.resource).commit))
    }
  }
  assert.ok(notes.includes('with local patches'))
  assert.ok(notes.includes(`ruyi ${config.ruyi.version} (linux-arm64, linux-x64, linux-riscv64)`))
})
