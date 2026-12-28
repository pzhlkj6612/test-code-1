// SPDX-License-Identifier: Apache-2.0
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const config = require('../../config/release.json')
const { TARGETS, validateVersion, validateRuyi, outputAsset, parseChecksum, resourceById } = require('./package-utils')
const { sha256 } = require('./utils')
const { validateExtensions, isPatched } = require('./package-extensions')
const { createProgram, runCli } = require('./cli')

function validateReleaseRequest(ref, version, defaultBranch) {
  if (typeof defaultBranch !== 'string' || !defaultBranch) {
    throw new Error('Default branch is required')
  }
  if (ref !== `refs/heads/${defaultBranch}`) {
    throw new Error(`Manual releases must run on the default branch ${defaultBranch}`)
  }
  validateVersion(version)
  if (version !== config.releaseVersion) {
    throw new Error(`Requested version ${version} does not match configured releaseVersion ${config.releaseVersion}`)
  }
}

function check(releaseState) {
  const version = config.releaseVersion
  validateVersion(version)
  if (!releaseState || typeof releaseState !== 'object'
    || typeof releaseState.releaseExists !== 'boolean'
    || typeof releaseState.tagExists !== 'boolean') {
    throw new Error('Invalid release state')
  }
  if (releaseState.releaseExists) {
    throw new Error(`Release ${version} already exists; use a new downstream version`)
  }
  if (releaseState.tagExists) {
    throw new Error(`Tag ${version} already exists; use a new downstream version`)
  }
  return { include: TARGETS }
}

async function verifyArtifacts(directory) {
  const version = config.releaseVersion
  validateVersion(version)
  const expected = TARGETS.flatMap((target) => {
    const name = outputAsset(target, version)
    return [name, `${name}.sha256`]
  }).sort()
  const actual = fs.readdirSync(directory).sort()
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`Expected packages and checksums: ${expected.join(', ')}; found: ${actual.join(', ')}`)
  }
  for (const target of TARGETS) {
    const name = outputAsset(target, version)
    const file = path.join(directory, name)
    const stats = fs.statSync(file)
    if (!stats.isFile() || stats.size === 0) {
      throw new Error(`Empty or invalid package: ${name}`)
    }
    const expectedHash = parseChecksum(fs.readFileSync(`${file}.sha256`, 'utf8'), name)
    if (await sha256(file) !== expectedHash) {
      throw new Error(`Release artifact checksum mismatch: ${name}`)
    }
  }
  return expected
}

function releaseNotes(version = config.releaseVersion) {
  validateVersion(version)
  const ruyi = validateRuyi()
  const extensions = validateExtensions()
  const extensionsList = extensions.map((extension) => {
    const resource = extension.source === 'build' ? resourceById(extension.resource) : undefined
    const patched = isPatched(extension) ? '，含本地补丁 / with local patches' : ''
    return `- ${extension.id} ${extension.version}${resource ? ` (源码 / Source: \`${resource.commit}\`${patched})` : ''}`
  }).join('\n')
  const ruyiTargets = ruyi.targets.map(entry => `${entry.platform}-${entry.arch}`).join(', ')

  const warning = version.includes('-beta.')
    ? `> **测试版 / Pre-release**
> 此版本仅供测试。日常使用请下载最新稳定版。
> This build is for testing. For everyday use, download the latest stable release.

`
    : ''

  return `${warning}## 安装说明

- 根据运行 IDE 的电脑选择安装包，下载对应的 \`.sha256\` 文件校验完整性。IDE 不会自动更新，请手动安装新版本。
- **macOS**：磁盘映像（DMG）未签名，应用仅有临时签名，未经 Apple 公证，系统可能会阻止启动。
- **Windows**：可执行文件保留了 VSCodium 的图标和版本信息。

## Installation notes

- Choose the package for the computer running the IDE and verify it with the matching \`.sha256\` file. Install updates manually; the IDE does not update itself.
- **macOS:** The DMG is unsigned. The app is ad-hoc signed and not notarized, so Gatekeeper may block it.
- **Windows:** Executables retain VSCodium icons and embedded version information.

<details>
<summary>组件版本 / Component versions</summary>

- RuyiSDK IDE ${version}
- VSCodium ${config.baseVersion}
${extensionsList}
- ruyi ${ruyi.version} (${ruyiTargets})

</details>`
}

function parseArguments(argv, output) {
  let parsed
  const program = createProgram('release.js', 'Validate, verify and describe a RuyiSDK IDE release', output)
  program.command('check')
    .description('Validate saved GitHub release state and append the release matrix to an output file')
    .argument('<release-state>', 'JSON file with releaseExists and tagExists booleans')
    .argument('<output-file>', 'GitHub Actions output file to append the matrix to')
    .action((releaseState, outputFile) => {
      parsed = { command: 'check', releaseState, output: outputFile }
    })
  program.command('verify')
    .description('Verify that a directory contains exactly the expected packages and checksums')
    .argument('<artifact-directory>', 'directory containing release packages')
    .action((directory) => {
      parsed = { command: 'verify', directory }
    })
  program.command('notes')
    .description('Write release notes')
    .argument('<output-file>', 'file to write the release notes to')
    .action((outputFile) => {
      parsed = { command: 'notes', output: outputFile }
    })
  program.parse(argv, { from: 'user' })
  return parsed
}

async function main(argv) {
  const args = parseArguments(argv)
  if (args.command === 'check') {
    const result = check(JSON.parse(fs.readFileSync(args.releaseState, 'utf8')))
    fs.appendFileSync(args.output, `matrix=${JSON.stringify(result)}\n`)
  } else if (args.command === 'verify') {
    await verifyArtifacts(path.resolve(args.directory))
  } else {
    fs.writeFileSync(args.output, `${releaseNotes()}\n`)
  }
}

if (require.main === module) {
  runCli(main)
}

module.exports = { validateReleaseRequest, check, verifyArtifacts, releaseNotes, parseArguments, main }
