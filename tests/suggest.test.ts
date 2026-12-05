import { test } from 'node:test'
import assert from 'node:assert/strict'
import { suggest } from '../src/suggest.ts'

const options = (...values: string[]) => values.map((value) => ({ value, label: value }))

test('подсказки учитывают место совпадения, длину и алфавит', () => {
  const { matches } = suggest(options('лапти', 'аптечка', 'б_апт', 'а/апт', 'аптека', 'д-апт', 'я апт', 'лапт/апт', 'кот'), 'апт')
  assert.deepEqual(matches.map(({ value, start }) => [value, start]), [
    ['аптека', 0], ['аптечка', 0], ['а/апт', 2], ['б_апт', 2], ['д-апт', 2], ['я апт', 2], ['лапт/апт', 5], ['лапти', 1],
  ])
})

test('ё и е, регистр и NFC совпадают, а подсветка сохраняет исходные буквы', () => {
  const { exact, matches } = suggest(options('Алёна', 'Се\u0308ла', 'Йод'), 'ЕЛ')
  assert.equal(exact, null)
  assert.deepEqual(matches, [{ value: 'Се\u0308ла', label: 'Сёла', start: 1, end: 3 }])
  assert.equal(suggest(options('Алёна'), '  АЛЕНА ').exact?.value, 'Алёна')
  assert.equal(suggest(options('Йод'), 'и\u0306од').exact?.value, 'Йод')
})

test('ограничение применяется после ранжирования, пустой запрос не раскрывает список', () => {
  const values = options(...Array.from({ length: 12 }, (_, i) => `лапт-${i}`), 'аптека')
  assert.deepEqual(suggest(values, 'апт').matches.map(({ value }) => value), [
    'аптека', 'лапт-0', 'лапт-1', 'лапт-2', 'лапт-3', 'лапт-4', 'лапт-5', 'лапт-6',
  ])
  assert.deepEqual(suggest(values, '   '), { exact: null, matches: [] })
})
