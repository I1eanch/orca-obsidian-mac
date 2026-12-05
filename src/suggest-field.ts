import { suggest, type SuggestOption, type Suggestion } from './suggest.ts'
import type { Key } from './i18n.ts'

export function createSuggestField(template: HTMLTemplateElement, id: string, label: Key, changed: (value: string | null) => void, touched?: () => void) {
  const element = template.content.firstElementChild!.cloneNode(true) as HTMLElement
  const input = element.querySelector('input')!
  const list = element.querySelector('ul')!
  const clear = element.querySelector('button')!
  input.id = id
  input.dataset.i18nPlaceholder = input.dataset.i18nAria = label
  input.setAttribute('aria-controls', list.id = `${id}-suggestions`)
  template.before(element)

  let selected: SuggestOption | null = null
  let options: readonly SuggestOption[] = []
  let matches: Suggestion[] = []
  let active = 0
  let draft = false
  let expanded = false

  function sync(): void {
    clear.hidden = !input.value
    input.toggleAttribute('data-active', selected !== null)
    input.setAttribute('aria-expanded', String(!list.hidden))
    if (list.hidden) input.removeAttribute('aria-activedescendant')
  }

  function close(): void {
    expanded = false
    list.hidden = true
    sync()
  }

  function set(option: SuggestOption | null): void {
    selected = option
    draft = false
    input.value = option?.label ?? ''
    close()
  }

  function choose(index: number): void {
    const choice = matches[index]
    if (!choice) return
    const previous = selected?.value
    set(choice)
    if (previous !== choice.value) changed(choice.value)
    touched?.()
  }

  function markActive(): void {
    for (let i = 0; i < list.children.length; i++) list.children[i].setAttribute('aria-selected', String(i === active))
    input.setAttribute('aria-activedescendant', list.children[active].id)
  }

  function update(): void {
    if (!draft) return
    const previous = selected?.value ?? null
    const result = suggest(options, input.value)
    selected = result.exact
    matches = result.matches
    list.hidden = !expanded || !matches.length
    if (!list.hidden) {
      active = Math.max(0, matches.findIndex(({ value }) => value === result.exact?.value))
      list.replaceChildren(...matches.map(({ label, start, end }, i) => {
        const row = document.createElement('li')
        const mark = document.createElement('mark')
        row.id = `${list.id}-${i}`
        row.dataset.index = String(i)
        row.setAttribute('role', 'option')
        row.title = label
        mark.textContent = label.slice(start, end)
        row.append(label.slice(0, start), mark, label.slice(end))
        return row
      }))
      markActive()
    }
    sync()
    const value = selected?.value ?? null
    if (previous !== value) changed(value)
  }

  input.addEventListener('input', () => {
    draft = expanded = true
    update()
    touched?.()
  })
  input.addEventListener('focus', () => {
    if (!draft) return
    expanded = true
    update()
  })
  input.addEventListener('blur', () => {
    if (selected && draft) set(selected)
    else close()
  })
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || list.hidden) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      active = (active + step + matches.length) % matches.length
      markActive()
      list.children[active].scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
      if (event.key === 'Enter') event.preventDefault()
      choose(active)
    }
  })
  // Клик по строке не должен сначала вызвать blur и удалить саму строку.
  list.addEventListener('mousedown', (event) => event.preventDefault())
  list.addEventListener('click', (event) => {
    const option = (event.target as HTMLElement).closest<HTMLElement>('[data-index]')
    if (option) choose(Number(option.dataset.index))
  })
  clear.addEventListener('click', () => {
    input.focus()
    const hadValue = selected !== null
    set(null)
    if (hadValue) changed(null)
    touched?.()
  })

  return {
    element,
    input,
    get value() { return selected?.value ?? null },
    set,
    setOptions(next: readonly SuggestOption[]) {
      options = next
      update()
    },
  }
}
