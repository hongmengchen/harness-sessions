import { unified } from 'unified'
import parse from 'remark-parse'
import gfm from 'remark-gfm'

const parser = unified().use(parse).use(gfm)
const taskPrefix = /^(?:[-+*]|\d+[.)])[ \t]+\[([ xX-])\](?=[ \t]|\r?$)/m

export function isPending(task) {
  return !task.done && !task.cancelled
}

export function taskProgress(items) {
  const cancelled = items.filter(task => task.cancelled).length
  return { done: items.filter(task => task.done).length, total: items.length - cancelled, cancelled }
}

// GFM skips empty tasks and doesn't recognize [-]. Extend actual list
// items without rewriting offsets, links, quoted examples or code blocks.
function classify(node,body) {
  if (node.type==='blockquote'||node.type==='code'||node.type==='html') return false
  let pending=false
  if (node.type==='listItem') {
    if (node.checked==null) {
      const start=node.position.start.offset
      const end=body.indexOf('\n',start)
      const line=body.slice(start,end<0?body.length:end)
      const prefix=taskPrefix.exec(line)
      if (prefix && (prefix[1]==='-' || !line.slice(prefix[0].length).trim())) {
        node.checked=/[xX]/.test(prefix[1])
        if (prefix[1]==='-') node.cancelled=true
        node.hasLiteralMarker=true
      }
    }
    pending=node.checked===false&&!node.cancelled
  }
  for (const child of node.children||[]) if (classify(child,body)) pending=true
  if (node.type==='listItem') node.closed=!pending
  return pending
}

let cachedBody, cachedTree
function tree(body) {
  if (cachedBody !== body) {
    const parsed=parser.parse(body)
    classify(parsed,body)
    cachedBody=body
    cachedTree=parsed
  }
  return cachedTree
}

function title(node) {
  return node?.value ?? node?.alt ?? (node?.children || []).map(title).join('')
}
function taskTitle(item) {
  const label=title(item.children[0]).trim()
  return item.hasLiteralMarker ? label.replace(/^\[[ xX-]\][ \t]*/, '') : label
}

// Only editable list items are tasks. Excerpts and example code are inert.
export function checklist(body) {
  const items = []
  function walk(node) {
    if (node.type === 'blockquote' || node.type === 'code') return
    if (node.type === 'listItem' && typeof node.checked === 'boolean') {
      const start = node.position.start.offset
      const pos = body.indexOf('[', start) + 1
      items.push({ start, pos, done: node.checked, ...(node.cancelled && {cancelled:true}), label: taskTitle(node).slice(0,240) })
    }
    node.children?.forEach(walk)
  }
  walk(tree(body))
  return items
}

// Copy the selected task's complete Markdown subtree, without its own list
// marker or checkbox. Child tasks and continuation text stay with the parent.
export function taskContent(body, marker) {
  if(typeof body!=='string'||!Number.isSafeInteger(marker)||marker<0)return null
  let result=null
  function walk(node){
    if(result!==null||node.type==='blockquote'||node.type==='code'||node.type==='html')return
    if(node.type==='listItem'&&typeof node.checked==='boolean'){
      const at=node.position.start.offset,lineEnd=body.indexOf('\n',at)
      const line=body.slice(at,lineEnd<0?body.length:lineEnd)
      const match=taskPrefix.exec(line)
      if(match&&at+match[0].lastIndexOf('[')===marker){
        result=body.slice(marker+3,node.position.end.offset).replace(/^[ \t]+/,'')
        return
      }
    }
    node.children?.forEach(walk)
  }
  walk(tree(body))
  return result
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
        const match=taskPrefix.exec(line)
        return {start,end:item.position.end.offset,at,
          marker:typeof item.checked==='boolean'&&match?at+match[0].lastIndexOf('['):null,
          checked:item.checked,cancelled:!!item.cancelled,closed:item.closed,label:taskTitle(item).slice(0,240),
          signature:JSON.stringify(item,(key,value)=>key==='position'?undefined:value)}
      })
      // Inline-nested lists share a line with a parent marker; moving those
      // lines independently could change their parent, so leave them intact.
      if(rows.some(row=>row.marker!==null) && rows.every(row=>
        /^[ \t]*$/.test(body.slice(row.start,row.at))) &&
        rows.every((row,i)=>!i||rows[i-1].end<=row.start))
        groups.push({at:node.position.start.offset,ordered:node.ordered,rows})
    }
    node.children?.forEach(walk)
  }
  walk(tree(body))
  return groups
}

// Blank lines and ordinary list items define independent task blocks, even
// when Markdown considers them part of one loose list.
const BLOCK_SETTING_RE = /^[ \t]*<!-- harness-sessions:(?:task-sort=(on|off))?(?:[ \t]*task-collapse=(on|off))? -->[ \t]*\r?\n$/
function blockSetting(body,start){
  if(!start)return null
  const from=body.lastIndexOf('\n',start-2)+1
  const match=BLOCK_SETTING_RE.exec(body.slice(from,start))
  if(!match||(!match[1]&&!match[2]))return null
  return {from,to:start,mode:match[1]||'inherit',collapseDone:match[2]==='on'}
}
function formatBlockSetting(indent,newline,mode,collapseDone){
  const parts=[]
  if(mode==='on'||mode==='off')parts.push('task-sort='+mode)
  if(collapseDone)parts.push('task-collapse=on')
  return parts.length?indent+'<!-- harness-sessions:'+parts.join(' ')+' -->'+newline:''
}
export function collapsedRows(block){
  if(!block.collapseDone)return []
  const rows=block.rows.filter(row=>row.closed)
  // Keep a visible row for the expand control, even when the block is closed.
  return rows.length===block.rows.length?rows.slice(1):rows
}
export function taskBlocks(body) {
  const blocks=[]
  for(const group of taskGroups(body)){
    let rows=[]
    const flush=()=>{
      if(rows.length){
        const setting=blockSetting(body,rows[0].start)
        blocks.push({group,rows,start:rows[0].start,end:rows.at(-1).end,mode:setting?.mode||'inherit',collapseDone:!!setting?.collapseDone,setting})
      }
      rows=[]
    }
    for(const row of group.rows){
      if(row.marker===null){flush();continue}
      if(rows.length && (body.slice(rows.at(-1).end,row.start).match(/\n/g)||[]).length>1)flush()
      rows.push(row)
    }
    flush()
  }
  return blocks
}

function taskShape(body){
  const rows=[]
  function walk(node,depth){
    if(node.type==='blockquote'||node.type==='code'||node.type==='html')return
    if(node.type==='list')depth++
    if(node.type==='listItem'&&typeof node.checked==='boolean')rows.push([depth,node.checked,!!node.cancelled,taskTitle(node)])
    node.children?.forEach(child=>walk(child,depth))
  }
  walk(tree(body),0)
  return JSON.stringify(rows)
}

// Store the override as a portable Markdown comment immediately before the
// block. Verify the task hierarchy and contents after parsing the change.
function updateBlockSetting(body,marker,nextMode,nextCollapse){
  const block=taskBlocks(body).find(b=>b.rows.some(row=>row.marker===marker))
  if(!block)return null
  const mode=nextMode??block.mode
  const collapseDone=nextCollapse??block.collapseDone
  if(block.mode===mode&&block.collapseDone===collapseDone)return null
  const from=block.setting?.from??block.start,to=block.setting?.to??block.start
  const indent=body.slice(block.rows[0].start,block.rows[0].at)
  const newline=body.includes('\r\n')?'\r\n':'\n'
  const insert=formatBlockSetting(indent,newline,mode,collapseDone)
  const next=body.slice(0,from)+insert+body.slice(to)
  if(taskShape(body)!==taskShape(next))return null
  const expectedMarker=block.rows[0].marker+insert.length-(to-from)
  const updated=taskBlocks(next).find(b=>b.rows[0].marker===expectedMarker)
  if(!updated||updated.mode!==mode||updated.collapseDone!==collapseDone||updated.rows.length!==block.rows.length)return null
  return {from,to,insert,body:next,marker:expectedMarker,mode,collapseDone}
}
export function setBlockSort(body,marker,mode){
  if(!['inherit','on','off'].includes(mode))return null
  return updateBlockSetting(body,marker,mode,undefined)
}
export function setBlockCollapse(body,marker,collapseDone){
  return updateBlockSetting(body,marker,undefined,!!collapseDone)
}

// Reparse the replacement and compare item subtrees so moving a task cannot
// silently change its continuation text, children or surrounding list.
function reorderGroup(body,group,order,destination) {
  const rows=group.rows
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

// Return one atomic replacement, or null for a no-op/unsafe move.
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
  return reorderGroup(body,group,order,destination)
}

// Toggle and optionally stably partition this contiguous block only.
export function toggleTask(body,pos,autoSort=true,state) {
  const item=checklist(body).find(row=>row.pos===pos)
  if(!item||!/[ xX-]/.test(body[pos]||''))return null
  if(state===undefined)state=isPending(item)?'done':'pending'
  const insert=state==='pending'?' ':state==='done'?'x':state==='cancelled'?'-':null
  if(insert===null)return null
  const unsorted=body.slice(0,pos)+insert+body.slice(pos+1)
  const unchanged={from:pos,to:pos+1,insert,marker:pos-1,body:unsorted,unsorted,moved:false}
  const block=taskBlocks(unsorted).find(b=>b.rows.some(row=>row.marker===pos-1))
  const enabled=block?.mode==='on'||(block?.mode!=='off'&&autoSort)
  if(!enabled||!block||block.rows.length<2)return unchanged
  const {group,rows}=block
  const indices=rows.map(row=>group.rows.indexOf(row))
  const active=i=>!group.rows[i].checked&&!group.rows[i].cancelled
  const sorted=[...indices.filter(active),...indices.filter(i=>!active(i))]
  const order=group.rows.map((_,i)=>i)
  indices.forEach((slot,i)=>{order[slot]=sorted[i]})
  if(order.every((value,i)=>value===i))return unchanged
  const destination=order.indexOf(group.rows.findIndex(row=>row.marker===pos-1))
  const result=reorderGroup(unsorted,group,order,destination)
  return result?{...result,unsorted,moved:true}:{...unchanged,unsafe:true}
}

export function normalize(body) {
  if (!/^[ \t]*\[[ xX-]\]/m.test(body)) return body
  const lines = new Set()
  function walk(node) {
    if (node.type === 'code' || node.type === 'blockquote' || node.type === 'inlineCode' || node.type === 'html') {
      for (let i=node.position.start.line;i<=node.position.end.line;i++) lines.add(i)
    } else node.children?.forEach(walk)
  }
  walk(tree(body))
  return body.split('\n').map((line,i)=>lines.has(i+1) ? line :
    line.replace(/^([ \t]*)\[([ xX-])\](?=\s|$)/,'$1- [$2]')).join('\n')
}
