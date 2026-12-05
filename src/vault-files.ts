import { chmodSync, lstatSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ignoredName, isInside } from './tree.ts'

export const NOTE_EXT = /\.md$/i
export const pathKey = (path: string): string => process.platform === 'darwin' ? path.normalize('NFC') : path
export const relativePath = (root: string, path: string): string => relative(root, path).split(sep).join('/')
export const hidden = (rel: string): boolean => rel.split('/').some(ignoredName)

type ErrorCode = 'invalid_params' | 'conflict' | 'unavailable' | 'too_large'
export const vaultError = (code: ErrorCode, message: string): Error => Object.assign(new Error(message), { code })

export function entryStat(path: string) {
  try {
    return lstatSync(path, { throwIfNoEntry: false })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error
  }
}

export function vaultPath(root: string, input: string): string {
  const path = resolve(root, input)
  if (!isInside(root, path)) throw vaultError('invalid_params', 'outside vault')
  return path
}

export function existing(root: string, path: string, kind?: 'file' | 'dir') {
  // Сам root может быть symlink, путь внутри не должен выходить за реальный root.
  const stat = pathKey(path) === pathKey(root) ? entryStat(realpathSync(root)) : entryStat(path)
  if (!stat || kind === 'file' && !stat.isFile() || kind === 'dir' && !stat.isDirectory()) {
    throw vaultError('invalid_params', kind === 'file' ? 'not a file in vault' : kind === 'dir' ? 'not a folder in vault' : 'not in vault')
  }
  if (!isInside(realpathSync(root), realpathSync(path))) throw vaultError('invalid_params', 'outside vault')
  return stat
}

export function visiblePath(root: string, input: string): string {
  const path = vaultPath(root, input)
  if (hidden(relativePath(root, path))) throw vaultError('invalid_params', 'hidden path in vault')
  const realRoot = realpathSync.native(root)
  const realPath = realpathSync.native(path)
  if (!isInside(realRoot, realPath) || hidden(relativePath(realRoot, realPath))) {
    throw vaultError('invalid_params', 'outside visible vault')
  }
  return path
}

export function relativeTarget(note: string, href: string): { path: string; suffix: string } | undefined {
  if (!href || /^(?:[a-z][\w+.-]*:|[/?#\\])/i.test(href)) return undefined
  const suffixAt = href.search(/[?#]/)
  const pathname = suffixAt < 0 ? href : href.slice(0, suffixAt)
  const escaped = pathname.replace(/\\([\\()<> ])/g, '$1').replace(/%(?![0-9a-f]{2})/gi, '%25')
  try {
    const path = fileURLToPath(new URL(escaped, pathToFileURL(note)))
    return { path, suffix: suffixAt < 0 ? '' : href.slice(suffixAt) }
  } catch (error) {
    if (!(error instanceof URIError) && !(error instanceof TypeError)) throw error
  }
}

export function relativeHref(note: string, path: string, suffix: string): string {
  return (relativePath(dirname(note), path) || '.').split('/').map((part) =>
    encodeURIComponent(part).replace(/\(/g, '%28').replace(/\)/g, '%29')
  ).join('/') + suffix
}

export function stageWrite(path: string, text: string, mode: number): { path: string; close: () => void } {
  const dir = mkdtempSync(join(dirname(path), '.orca-'))
  const temp = join(dir, 'note')
  const close = () => rmSync(dir, { recursive: true, force: true })
  try {
    writeFileSync(temp, text)
    chmodSync(temp, mode & 0o777)
    return { path: temp, close }
  } catch (error) {
    close()
    throw error
  }
}

export function replaceNote(path: string, text: string, mode: number) {
  const stage = stageWrite(path, text, mode)
  try {
    renameSync(stage.path, path)
  } finally {
    stage.close()
  }
}

export function expectedLine(text: string, line: number, expected: string): number {
  if (!Number.isSafeInteger(line) || line < 1) throw vaultError('invalid_params', 'invalid line number')
  let start = 0
  for (let n = 1; n < line; n++) {
    const next = text.indexOf('\n', start)
    if (next < 0) throw vaultError('conflict', 'line changed')
    start = next + 1
  }
  const next = text.indexOf('\n', start)
  const end = next < 0 ? text.length : next - Number(text[next - 1] === '\r')
  if (text.slice(start, end) !== expected) throw vaultError('conflict', 'line changed')
  return start
}
