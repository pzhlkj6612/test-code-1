// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

// Before extension scanning, languagepacks.json may be absent or refer to an older installation.
export async function withBundledChinese(packs, locale) {
  if (locale !== 'zh-cn') {
    return packs
  }

  const cached = packs?.[locale]
  const translations = { ...cached?.translations }
  const stock = 'ms-ceintl.vscode-language-pack-zh-hans'
  const hash = createHash('sha256')
  for (const id of [stock, 'ruyisdk-ide.language-pack-zh-cn']) {
    const root = path.resolve(import.meta.dirname, '../extensions', id)
    const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
    // Retain a user-installed stock update, but always relocate our supplement.
    const installed = cached?.extensions?.find(entry => entry.extensionIdentifier.id.toLowerCase() === id)
    if (id === stock && installed && installed.version !== manifest.version && existsSync(translations.vscode)) {
      hash.update(installed.version)
      continue
    }
    hash.update(manifest.version)
    const pack = manifest.contributes.localizations.find(entry => entry.languageId === locale)
    for (const entry of pack.translations) {
      translations[entry.id] = path.resolve(root, entry.path)
    }
  }
  // The cache contains absolute paths, including those of extra user translations.
  const digest = hash.update(JSON.stringify(translations)).digest('hex')
  return { ...packs, [locale]: { ...cached, hash: digest, translations } }
}
