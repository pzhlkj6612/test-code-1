// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'

// First launch precedes extension scanning, so languagepacks.json may not exist yet.
export async function withBundledChinese(packs, locale) {
  if (locale !== 'zh-cn' || packs?.['zh-cn']) {
    return packs
  }

  const root = path.resolve(import.meta.dirname, '../extensions/ms-ceintl.vscode-language-pack-zh-hans')
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  const pack = manifest.contributes.localizations.find(entry => entry.languageId === locale)
  const translations = Object.fromEntries(pack.translations.map(entry => [entry.id, path.resolve(root, entry.path)]))
  // Cached translations contain absolute paths and must not survive moving a portable install.
  const hash = createHash('sha256').update(root).update(manifest.version).digest('hex')
  return { ...packs, [locale]: { hash, translations } }
}
