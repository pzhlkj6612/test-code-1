// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'

// Before extension scanning, languagepacks.json may be absent or refer to an older installation.
export async function withBundledChinese(packs, locale) {
  if (locale !== 'zh-cn') {
    return packs
  }

  const root = path.resolve(import.meta.dirname, '../extensions/ms-ceintl.vscode-language-pack-zh-hans')
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  const pack = manifest.contributes.localizations.find(entry => entry.languageId === locale)
  const cached = packs?.[locale]
  const translations = { ...cached?.translations }
  for (const entry of pack.translations) {
    translations[entry.id] = path.resolve(root, entry.path)
  }
  // The cache contains absolute paths, including those of extra user translations.
  const hash = createHash('sha256').update(manifest.version).update(JSON.stringify(translations)).digest('hex')
  return { ...packs, [locale]: { ...cached, hash, translations } }
}
