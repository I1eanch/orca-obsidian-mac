import { test } from 'node:test'
import assert from 'node:assert/strict'
import { headingAnchor, parseBlocks, parseFrontmatter, parseInline } from '../src/markdown.ts'

test('제목, 문단(줄바꿈 유지), 목록을 나눈다', () => {
  const blocks = parseBlocks('# Title\n\nfirst line\nsecond line\n\n- a\n- b\n')
  assert.deepEqual(blocks, [
    { kind: 'heading', level: 1, text: 'Title', anchor: 'title', id: 'heading-title' },
    { kind: 'paragraph', text: 'first line\nsecond line' },
    { kind: 'list', items: [
      { text: 'a', checked: null, line: 6, source: '- a' },
      { text: 'b', checked: null, line: 7, source: '- b' },
    ] },
  ])
})

test('задачи сохраняют номер и исходную строку с учётом frontmatter и CRLF', () => {
  const blocks = parseBlocks('---\r\nstatus: draft\r\n---\r\n\r\n  - [ ] todo  \r\n1. [X] done\r\n2. second')
  assert.deepEqual(blocks, [{ kind: 'list', items: [
    { text: 'todo  ', checked: false, line: 5, source: '  - [ ] todo  ' },
    { text: 'done', checked: true, line: 6, source: '1. [X] done' },
    { text: 'second', checked: null, line: 7, source: '2. second' },
  ] }])
})

test('코드 블록 안의 기호는 그대로 둔다', () => {
  const blocks = parseBlocks('```\n# not a heading\n- not a list\n```')
  assert.deepEqual(blocks, [{ kind: 'code', lang: '', text: '# not a heading\n- not a list' }])
})

test('frontmatter разбирает скаляры, кавычки и оба вида списков, тело остаётся без изменений', () => {
  const text = '\uFEFF---\r\nstatus: "в работе"\r\ndate: 2026-02-03\r\ntags: [first, "x,y", \'it\'\'s ok, yes\']\r\naliases:\r\n- \'Моя заметка\'\r\n  - "Note: 2"\r\n---\r\n# Real\r\n'
  assert.deepEqual(parseFrontmatter(text), {
    props: { status: 'в работе', date: '2026-02-03', tags: ['first', 'x,y', "it's ok, yes"], aliases: ['Моя заметка', 'Note: 2'] },
    body: '# Real\r\n',
  })
  assert.deepEqual(parseFrontmatter('---\nstatus: draft\n# Unclosed'), { props: {}, body: '---\nstatus: draft\n# Unclosed' })
  assert.deepEqual(parseBlocks(text), [{ kind: 'heading', level: 1, text: 'Real', anchor: 'real', id: 'heading-real' }])
})

test('якоря заголовков сопоставляются без регистра и пробелов, а id не повторяются', () => {
  const headings = parseBlocks('# **Мой** раздел ##\n## мой  раздел\n## Мой раздел-2\n\nДругой раздел\n-----')
  assert.deepEqual(headings, [
    { kind: 'heading', level: 1, text: '**Мой** раздел', anchor: 'мойраздел', id: 'heading-мойраздел' },
    { kind: 'heading', level: 2, text: 'мой  раздел', anchor: 'мойраздел', id: 'heading-мойраздел-2' },
    { kind: 'heading', level: 2, text: 'Мой раздел-2', anchor: 'мойраздел-2', id: 'heading-мойраздел-2-2' },
    { kind: 'heading', level: 2, text: 'Другой раздел', anchor: 'другойраздел', id: 'heading-другойраздел' },
  ])
  assert.equal(headingAnchor(' МОЙ\tРаздел '), 'мойраздел')
})

test('인라인: 굵게, 기울임, 코드, 위키링크', () => {
  assert.deepEqual(parseInline('a **b** *c* `d` [[Note]] e'), [
    { kind: 'text', text: 'a ' },
    { kind: 'strong', text: 'b' },
    { kind: 'text', text: ' ' },
    { kind: 'em', text: 'c' },
    { kind: 'text', text: ' ' },
    { kind: 'code', text: 'd' },
    { kind: 'text', text: ' ' },
    { kind: 'wiki', text: 'Note' },
    { kind: 'text', text: ' e' },
  ])
})

test('HTML 조각은 텍스트로 남는다', () => {
  assert.deepEqual(parseInline('<img src=x onerror=alert(1)>'), [{ kind: 'text', text: '<img src=x onerror=alert(1)>' }])
})

test('#태그는 태그로, 문장 중간의 # 과 제목은 태그가 아니다', () => {
  assert.deepEqual(parseInline('환기 #wise #현대알루미늄'), [
    { kind: 'text', text: '환기 ' },
    { kind: 'tag', text: '#wise' },
    { kind: 'text', text: ' ' },
    { kind: 'tag', text: '#현대알루미늄' },
  ])
  assert.deepEqual(parseInline('C#은 언어'), [{ kind: 'text', text: 'C#은 언어' }])
  assert.deepEqual(parseBlocks('# 제목')[0], { kind: 'heading', level: 1, text: '제목', anchor: '제목', id: 'heading-제목' })
})

test('цитата и callout Obsidian: строки «>» собираются в один блок, [!type] даёт тип и заголовок', () => {
  assert.deepEqual(parseBlocks('> первая\n> вторая\n\nтекст'), [
    { kind: 'quote', callout: null, title: '', text: 'первая\nвторая' },
    { kind: 'paragraph', text: 'текст' },
  ])
  assert.deepEqual(parseBlocks('> [!WARNING]- Осторожно\n> тело'), [
    { kind: 'quote', callout: 'warning', title: 'Осторожно', text: 'тело' },
  ])
  assert.deepEqual(parseBlocks('> [!tip]\n> совет')[0], { kind: 'quote', callout: 'tip', title: 'Tip', text: 'совет' })
})

test('markdown-ссылка показывает текст, адрес хранится отдельно; [[wiki]] не путается со ссылкой', () => {
  assert.deepEqual(parseInline('см. [план](Projects/План%20A.md) и [[Идея]]'), [
    { kind: 'text', text: 'см. ' },
    { kind: 'link', text: 'план', href: 'Projects/План%20A.md' },
    { kind: 'text', text: ' и ' },
    { kind: 'wiki', text: 'Идея' },
  ])
})

test('картинки: ![[файл|ширина]] и ![подпись|ширина](путь)', () => {
  assert.deepEqual(parseInline('![[Attachments/фото 1.png|300]]'), [
    { kind: 'image', src: 'Attachments/фото 1.png', alt: 'Attachments/фото 1.png', width: 300, wiki: true },
  ])
  assert.deepEqual(parseInline('до ![схема|240x100](img/a%20b.jpg) после'), [
    { kind: 'text', text: 'до ' },
    { kind: 'image', src: 'img/a%20b.jpg', alt: 'схема', width: 240, wiki: false },
    { kind: 'text', text: ' после' },
  ])
  assert.deepEqual(parseInline('![](https://youtu.be/x)'), [{ kind: 'image', src: 'https://youtu.be/x', alt: '', width: null, wiki: false }])
})

test('встраивание заметки отличается от ссылки и не склеивает соседние абзацы', () => {
  assert.deepEqual(parseBlocks('Первый\n![[Заметка#Раздел|Кратко]]\nВторой'), [
    { kind: 'paragraph', text: 'Первый' },
    { kind: 'embed', target: 'Заметка#Раздел', label: 'Кратко' },
    { kind: 'paragraph', text: 'Второй' },
  ])
  assert.deepEqual(parseInline('до ![[Заметка]] и [[Заметка]]'), [
    { kind: 'text', text: 'до ' },
    { kind: 'embed', target: 'Заметка', label: 'Заметка' },
    { kind: 'text', text: ' и ' },
    { kind: 'wiki', text: 'Заметка' },
  ])
})
