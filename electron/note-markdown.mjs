import { unified } from 'unified'
import parse from 'remark-parse'
import gfm from 'remark-gfm'

const parser = unified().use(parse).use(gfm)

function title(node) {
  return node.value ?? node.alt ?? (node.children || []).map(title).join('')
}

// Only editable list items are tasks. Excerpts and example code are inert.
export function checklist(body) {
  const items = []
  function walk(node) {
    if (node.type === 'blockquote' || node.type === 'code') return
    if (node.type === 'listItem' && typeof node.checked === 'boolean') {
      const start = node.position.start.offset
      const pos = body.indexOf('[', start) + 1
      items.push({ start, pos, done: node.checked, label: title(node.children[0]).trim().slice(0,240) })
    }
    node.children?.forEach(walk)
  }
  walk(parser.parse(body))
  return items
}

export function normalize(body) {
  if (!/^[ \t]*\[[ xX]\]/m.test(body)) return body
  const lines = new Set()
  function walk(node) {
    if (node.type === 'code' || node.type === 'blockquote' || node.type === 'inlineCode' || node.type === 'html') {
      for (let i=node.position.start.line;i<=node.position.end.line;i++) lines.add(i)
    } else node.children?.forEach(walk)
  }
  walk(parser.parse(body))
  return body.split('\n').map((line,i)=>lines.has(i+1) ? line :
    line.replace(/^([ \t]*)\[([ xX])\](?=\s|$)/,'$1- [$2]')).join('\n')
}
