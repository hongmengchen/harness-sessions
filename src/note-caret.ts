import type { Root, RootContent } from 'hast'
// Keep source positions on rendered text without changing Markdown semantics.
export function noteTextPositions() {
  return (tree: Root) => {
    function visit(parent: Root | RootContent) {
      if (!('children' in parent)) return
      parent.children = parent.children.map((node) => {
        if (node.type === 'text') {
          const position =
            node.position || ('tagName' in parent && parent.tagName === 'code' ? parent.position : null)
          const from = position?.start?.offset,
            to = position?.end?.offset
          if (Number.isInteger(from) && Number.isInteger(to))
            return {
              type: 'element',
              tagName: 'span',
              properties: {
                dataNoteFrom: from,
                dataNoteTo: to,
                dataNoteLiteral: 'tagName' in parent && parent.tagName === 'code' ? 'true' : 'false',
              },
              children: [node],
            }
        }
        visit(node)
        return node
      })
    }
    visit(tree)
  }
}

// Translate a UTF-16 offset in rendered text into the original Markdown.
// Markdown escapes, character references and continuation prefixes can make
// the rendered and source strings different lengths.
export function sourceOffset(
  source: string,
  from: number,
  to: number,
  text: string,
  offset: number,
  decodeEntity: (entity: string) => string,
  literal = false,
) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > source.length || from > to) return null
  const raw = source.slice(from, to)
  offset = Math.max(0, Math.min(offset, text.length))
  let i = 0,
    j = 0,
    position = null
  const fence = /^ {0,3}(?:`{3,}|~{3,})[^\n]*\n/.exec(raw)
  if (fence) i = fence[0].length
  while (i < raw.length && j < text.length) {
    const start = i
    let value = raw[i++]
    if (!literal && value === '\\' && i < raw.length && /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(raw[i]))
      value = raw[i++]
    else if (!literal && value === '&') {
      const match = /^&(?:#[xX][\da-fA-F]+|#\d+|[a-zA-Z][\da-zA-Z]+);/.exec(raw.slice(start))
      if (match) {
        const decoded = decodeEntity(match[0])
        if (decoded !== match[0]) {
          value = decoded
          i = start + match[0].length
        }
      }
    }
    if (!text.startsWith(value, j)) continue
    if (position === null) position = from + start
    if (offset <= j) return from + start
    if (offset < j + value.length) return from + start
    j += value.length
    position = from + i
    if (offset === j) return position
  }
  return offset === j ? position : null
}

export function browserSourceOffset(source: string, span: HTMLElement, offset: number) {
  const decoder = document.createElement('textarea')
  return sourceOffset(
    source,
    Number(span.dataset.noteFrom),
    Number(span.dataset.noteTo),
    span.textContent,
    offset,
    (entity) => {
      decoder.innerHTML = entity
      return decoder.value
    },
    span.dataset.noteLiteral === 'true',
  )
}
