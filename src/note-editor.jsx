import React, {useLayoutEffect, useRef} from 'react'
import {Compartment, EditorState, Prec, Transaction} from '@codemirror/state'
import {Decoration, EditorView, keymap, placeholder, WidgetType} from '@codemirror/view'
import {defaultKeymap, history, historyKeymap} from '@codemirror/commands'
import {markdown, markdownKeymap, markdownLanguage} from '@codemirror/lang-markdown'
import {editorBaseTheme, markdownDecorationsPlugin, nodeRulesFacet, raw} from '@latentic/live-markdown-core/codemirror/core/index'
import {fenceAutoCloseKeymap, fenceTypeAutoClose} from '@latentic/live-markdown-core/codemirror/code/fenceAutoClose'
import {fenceTabKeymap} from '@latentic/live-markdown-core/codemirror/code/fenceTabIndent'
import {blockCommandsKeymap, formatCommandsKeymap} from '@latentic/live-markdown-core/codemirror/format/index'
import {cursorModelKeymap, deleteNormalizerKeymap, flankingGuard, groupDeleteKeymap, selectionSync} from '@latentic/live-markdown-core/codemirror/interaction/index'
import {lineKeysKeymap, typedMarkers} from '@latentic/live-markdown-core/codemirror/lineKeys/lineKey'
import {continuationIndent, numberEditing} from '@latentic/live-markdown-core/codemirror/list/index'
import {mergeExtensions} from '@latentic/live-markdown-core/codemirror/extensions/loader'
import {armedTableField, tableArmedHighlight, tableField} from '@latentic/live-markdown-core/codemirror/table/index'
import {InlineCellSurface} from '@latentic/live-markdown-core/codemirror/tablev2/inlineCellSurface'
import {tableV2HoverControls} from '@latentic/live-markdown-core/codemirror/tablev2/tableV2HoverControls'
import {tableV2Interaction} from '@latentic/live-markdown-core/codemirror/tablev2/tableV2Interaction'
import {tableV2Sync} from '@latentic/live-markdown-core/codemirror/tablev2/tableV2Sync'
import {highlightExtension} from '@latentic/live-markdown-core/codemirror/extensions/highlightExtension'

const localAsset=/^assets\/[a-f0-9]{64}\.(png|jpeg|webp)$/

class NoteImage extends WidgetType {
  constructor(src,alt,load){super();this.src=src;this.alt=alt;this.load=load}
  eq(other){return other.src===this.src && other.alt===this.alt}
  toDOM(view){
    const container=document.createElement('span')
    container.className='cm-note-image'
    if(!localAsset.test(this.src)){
      container.textContent=`〔${this.alt||'图片'} · 仅显示本笔记附件〕`
      return container
    }
    const img=document.createElement('img')
    img.alt=this.alt||'截图'
    container.append(img)
    this.load(this.src).then(url=>{
      if(!container.isConnected || !/^data:image\/(png|jpeg|webp);base64,/.test(url))return
      img.onload=()=>view.requestMeasure()
      img.src=url
    }).catch(()=>{container.textContent=`〔${this.alt||'图片'} · 附件不可用〕`})
    return container
  }
  ignoreEvent(){return false}
}

class NoteTask extends WidgetType {
  constructor(from,checked,label){super();this.from=from;this.checked=checked;this.label=label}
  eq(other){return other.from===this.from&&other.checked===this.checked&&other.label===this.label}
  toDOM(view){
    const input=document.createElement('input')
    input.type='checkbox';input.className='cm-task-checkbox';input.checked=this.checked
    input.setAttribute('aria-label',(this.checked?'取消完成 ':'完成 ')+(this.label||'待办'))
    input.addEventListener('mousedown',event=>event.stopPropagation())
    input.addEventListener('click',event=>{
      event.stopPropagation()
      const marker=view.state.sliceDoc(this.from,this.from+3)
      if(/^\[[ xX]\]$/.test(marker))view.dispatch({
        changes:{from:this.from,to:this.from+3,insert:this.checked?'[ ]':'[x]'},userEvent:'input.format.task'
      })
    })
    return input
  }
  ignoreEvent(){return false}
}

function liveExtensions(load,table){
  // Keep the table surface so an in-progress cell can be committed on save.
  const tables={name:'session-note-tables',version:'1',extensions:[
    tableField,EditorView.atomicRanges.of(view=>view.state.field(tableField)),
    armedTableField,tableArmedHighlight,tableV2Sync(table),
    tableV2Interaction(table),tableV2HoverControls()
  ]}
  const modules=mergeExtensions([tables,highlightExtension])
  return [
    flankingGuard,lineKeysKeymap,typedMarkers,numberEditing,continuationIndent,
    fenceAutoCloseKeymap,fenceTypeAutoClose,fenceTabKeymap,
    keymap.of([...markdownKeymap,...defaultKeymap,...historyKeymap,{key:'Tab',run:()=>true,shift:()=>true}]),
    markdown({base:markdownLanguage,addKeymap:false,extensions:[{remove:['SetextHeading']},...modules.grammar]}),
    cursorModelKeymap,deleteNormalizerKeymap,groupDeleteKeymap,selectionSync,formatCommandsKeymap,blockCommandsKeymap,
    editorBaseTheme,
    markdownDecorationsPlugin,
    ...modules.extensions,
    nodeRulesFacet.of({
      // Match the existing reader's treatment of HTML and local-only images.
      HTMLBlock:raw('HTML source'), HTMLTag:raw('HTML source'),
      TaskMarker:ctx=>{
        for(let node=ctx.node.parent;node;node=node.parent)
          if(node.name==='Blockquote'||node.name==='FencedCode'||node.name==='CodeBlock')return {paint:'none'}
        const checked=/\[[xX]\]/.test(ctx.state.sliceDoc(ctx.from,ctx.to))
        const line=ctx.state.doc.lineAt(ctx.to)
        const label=ctx.state.sliceDoc(ctx.to,line.to).trim().slice(0,240)
        const spaceFollows=ctx.state.doc.sliceString(ctx.to,ctx.to+1)===' '
        return {paint:'widget',deco:Decoration.replace({widget:new NoteTask(ctx.from,checked,label)}),
          ...(spaceFollows?{atomicTo:ctx.to+1}:{})}
      },
      Image:ctx=>{
        const url=ctx.node.getChild('URL'), label=ctx.node.getChild('LinkLabel')
        if(!url)return {paint:'none'}
        const src=ctx.state.sliceDoc(url.from,url.to)
        const alt=label?ctx.state.sliceDoc(label.from+1,label.to-1):''
        return {paint:'widget',deco:Decoration.replace({widget:new NoteImage(src,alt,load)})}
      }
    })
  ]
}

function syncDocument(view, next){
  const current=view.state.doc.toString()
  if(current===next)return
  // Keep selection and history when the host normalizes or reloads a note.
  let from=0,oldEnd=current.length,newEnd=next.length
  while(from<oldEnd && from<newEnd && current[from]===next[from])from++
  while(oldEnd>from && newEnd>from && current[oldEnd-1]===next[newEnd-1]){oldEnd--;newEnd--}
  view.dispatch({changes:{from,to:oldEnd,insert:next.slice(from,newEnd)},annotations:Transaction.addToHistory.of(false)})
}

export function NoteEditor({value,readValue,mode,onChange,onSave,onBlur,onImage,onTableChange,onComposition,loadAsset,editorRef}){
  const parent=useRef(null)
  const latest=useRef({})
  latest.current={readValue,onChange,onSave,onBlur,onImage,onTableChange,onComposition,loadAsset}
  const modes=useRef(new Compartment())
  const viewRef=useRef(null)
  const table=useRef(null)
  if(!table.current)table.current=new InlineCellSurface()
  const extensions=useRef(null)
  if(!extensions.current){
    extensions.current={
      live:liveExtensions(src=>latest.current.loadAsset(src),table.current),
      source:[markdown({base:markdownLanguage}),keymap.of([...defaultKeymap,...historyKeymap])]
    }
  }
  useLayoutEffect(()=>{
    const view=new EditorView({parent:parent.current,state:EditorState.create({
      doc:value,
      extensions:[
        history(),EditorView.lineWrapping,
        placeholder('记录决定、下一步或暂缓原因…\n\n输入 - [ ] 添加待办，或粘贴截图'),
        EditorView.contentAttributes.of({'aria-label':'Markdown 笔记',spellcheck:'false'}),
        modes.current.of(extensions.current[mode]),
        Prec.highest(keymap.of([{key:'Mod-s',preventDefault:true,run:()=>{latest.current.onSave();return true}}])),
        EditorView.domEventHandlers({
          paste(event){
            const image=Array.from(event.clipboardData?.files||[]).find(f=>f.type.startsWith('image/'))
            if(!image)return false
            event.preventDefault();latest.current.onImage(image);return true
          },
          drop(event){
            const image=Array.from(event.dataTransfer?.files||[]).find(f=>f.type.startsWith('image/'))
            if(!image)return false
            event.preventDefault();latest.current.onImage(image);return true
          },
          blur(){latest.current.onBlur();return false}
        }),
        EditorView.updateListener.of(update=>{
          if(update.docChanged)latest.current.onChange(update.state.doc.toString())
        })
      ]
    })})
    view.commitNoteTable=restore=>{
      const active=table.current.active()
      if(!active)return
      const at=table.current.anchor()
      const keep=restore&&document.activeElement===table.current.editingElement()
      table.current.commit(view)
      if(keep&&at!==null)table.current.begin(view,at,active.ref,active.caret)
    }
    viewRef.current=view;editorRef.current=view
    return ()=>{view.commitNoteTable(false);viewRef.current=null;editorRef.current=null;view.destroy()}
  },[])
  useLayoutEffect(()=>{
    const view=viewRef.current
    if(view)syncDocument(view,latest.current.readValue())
  },[value])
  useLayoutEffect(()=>{
    viewRef.current?.dispatch({effects:modes.current.reconfigure(extensions.current[mode])})
  },[mode])
  return <div ref={parent} className="note-editor" onBlur={()=>latest.current.onBlur()}
    onCompositionStartCapture={()=>latest.current.onComposition(true)}
    onCompositionEndCapture={()=>latest.current.onComposition(false)}
    onInputCapture={e=>{if(e.target.closest?.('.cm-tablev2-editing [contenteditable]'))latest.current.onTableChange()}}/>
}
