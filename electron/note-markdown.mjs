import { unified } from 'unified'
import parse from 'remark-parse'
import gfm from 'remark-gfm'

const parser = unified().use(parse).use(gfm)
let cachedBody, cachedTree
function tree(body) {
  if (cachedBody !== body) { cachedBody=body; cachedTree=parser.parse(body) }
  return cachedTree
}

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
  walk(tree(body))
  return items
}

// Keep list boundaries and nested subtrees from the Markdown parser. Positions
// use UTF-16 offsets, the same units as CodeMirror and JavaScript strings.
export function taskGroups(body) {
  const groups=[]
  function walk(node) {
    if (node.type==='blockquote'||node.type==='code'||node.type==='html') return
    if (node.type==='list') {
      const rows=node.children.map(item=>{
        const at=item.position.start.offset
        const start=body.lastIndexOf('\n',at-1)+1
        const lineEnd=body.indexOf('\n',at)
        const line=body.slice(at,lineEnd<0?body.length:lineEnd)
        const match=/^(?:[-+*]|\d+[.)])[ \t]+\[([ xX])\]/.exec(line)
        return {start,end:item.position.end.offset,at,
          marker:typeof item.checked==='boolean'&&match?at+match[0].lastIndexOf('['):null,
          checked:item.checked,label:title(item.children[0]).trim().slice(0,240),
          signature:JSON.stringify(item,(key,value)=>key==='position'?undefined:value)}
      })
      // Inline-nested lists share a line with a parent marker; moving those
      // lines independently could change their parent, so leave them intact.
      if(rows.filter(row=>row.marker!==null).length>1 && rows.every(row=>
        /^[ \t]*$/.test(body.slice(row.start,row.at))) &&
        rows.every((row,i)=>!i||rows[i-1].end<=row.start))
        groups.push({at:node.position.start.offset,ordered:node.ordered,rows})
    }
    node.children?.forEach(walk)
  }
  walk(tree(body))
  return groups
}

// Return one atomic replacement, or null for a no-op/unsafe move. Reparse the
// result and compare item subtrees so continuation text never changes meaning.
export function moveTask(body,source,target,side) {
  if(!['before','after'].includes(side))return null
  const group=taskGroups(body).find(g=>g.rows.some(r=>r.marker===source)&&g.rows.some(r=>r.marker===target))
  if(!group)return null
  const rows=group.rows, from=rows.findIndex(r=>r.marker===source), to=rows.findIndex(r=>r.marker===target)
  let destination=to+(side==='after'?1:0)
  if(destination===from||destination===from+1)return null
  const order=rows.map((_,i)=>i)
  order.splice(from,1)
  if(from<destination)destination--
  order.splice(destination,0,from)
  const blocks=rows.map(row=>body.slice(row.start,row.end))
  const gaps=rows.slice(0,-1).map((row,i)=>body.slice(row.end,rows[i+1].start))
  const prefix=block=>/^([ \t]*\d+[.)][ \t]+)/.exec(block)?.[1]
  if(group.ordered&&blocks.some(block=>!prefix(block)))return null
  const result=order.map((index,slot)=>{
    const block=blocks[index]
    if(!group.ordered)return block
    const old=prefix(block), next=prefix(blocks[slot]), delta=next.length-old.length
    let rest=block.slice(old.length)
    // Changing 9. to 10. can otherwise detach indented continuation blocks.
    // Ambiguous tabs/lazy continuations are left alone and validated below.
    if(delta&&!old.includes('\t')&&!next.includes('\t'))rest=rest.replace(/(\r?\n)([ \t]*)([^\r\n]*)/g,(all,nl,indent,text)=>{
      if(!text||indent.includes('\t')||indent.length<old.length)return all
      return nl+' '.repeat(Math.max(0,indent.length+delta))+text
    })
    return next+rest
  })
  const insert=result.map((block,i)=>block+(gaps[i]||'')).join('')
  const start=rows[0].start,end=rows.at(-1).end
  const next=body.slice(0,start)+insert+body.slice(end)
  const check=taskGroups(next).find(g=>g.at===group.at&&g.ordered===group.ordered&&g.rows.length===rows.length)
  if(!check||check.rows.some((row,i)=>row.signature!==rows[order[i]].signature))return null
  return {from:start,to:end,insert,marker:check.rows[destination].marker,body:next}
}

export function normalize(body) {
  if (!/^[ \t]*\[[ xX]\]/m.test(body)) return body
  const lines = new Set()
  function walk(node) {
    if (node.type === 'code' || node.type === 'blockquote' || node.type === 'inlineCode' || node.type === 'html') {
      for (let i=node.position.start.line;i<=node.position.end.line;i++) lines.add(i)
    } else node.children?.forEach(walk)
  }
  walk(tree(body))
  return body.split('\n').map((line,i)=>lines.has(i+1) ? line :
    line.replace(/^([ \t]*)\[([ xX])\](?=\s|$)/,'$1- [$2]')).join('\n')
}
