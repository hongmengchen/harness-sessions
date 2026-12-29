import type { Identity, Jump } from './types'
import type { Text, Extension } from '@codemirror/state'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import type { Block } from '../electron/note-markdown.mjs'
export type NoteView = EditorView & { commitNoteTable?: (restore: boolean) => void }
type LoadAsset = (source: string) => Promise<string>
type Option = () => boolean
type BlockInfo = { block: Block; id: number; first: boolean; last: boolean; collapsedCount: number }
interface NoteEditorProps {
  value: string
  readValue: () => string
  mode: 'live' | 'source'
  readOnly?: boolean
  autoSort: boolean
  onChange: (value: string) => void
  onSave: () => void
  onBlur: () => void
  onImage: (file: File) => void
  onTableChange: () => void
  onComposition: (active: boolean) => void
  loadAsset: LoadAsset
  onJump: Jump
  editorRef: React.RefObject<NoteView | null>
}
import React, { useLayoutEffect, useRef, useState } from 'react'
import { getSavedImageWidth, saveImageWidth } from './note-image-menu.tsx'
import { NoteSelectionToolbar } from './note-selection-toolbar.tsx'
import { Compartment, EditorState, Prec, RangeSetBuilder, StateEffect, StateField, Transaction } from '@codemirror/state'
import { Decoration, EditorView, keymap, placeholder, ViewPlugin, WidgetType } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands'
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown'
import {
  editorBaseTheme,
  markdownDecorationsPlugin,
  nodeRulesFacet,
  raw,
} from '@latentic/live-markdown-core/codemirror/core/index'
import {
  fenceAutoCloseKeymap,
  fenceTypeAutoClose,
} from '@latentic/live-markdown-core/codemirror/code/fenceAutoClose'
import { fenceTabKeymap } from '@latentic/live-markdown-core/codemirror/code/fenceTabIndent'
import { blockCommandsKeymap, formatCommandsKeymap } from '@latentic/live-markdown-core/codemirror/format/index'
import {
  cursorModelKeymap,
  deleteNormalizerKeymap,
  flankingGuard,
  groupDeleteKeymap,
  selectionSync,
} from '@latentic/live-markdown-core/codemirror/interaction/index'
import { lineKeysKeymap, typedMarkers } from '@latentic/live-markdown-core/codemirror/lineKeys/lineKey'
import { continuationIndent, numberEditing } from '@latentic/live-markdown-core/codemirror/list/index'
import { mergeExtensions } from '@latentic/live-markdown-core/codemirror/extensions/loader'
import {
  armedTableField,
  tableArmedHighlight,
  tableField,
} from '@latentic/live-markdown-core/codemirror/table/index'
import { InlineCellSurface } from '@latentic/live-markdown-core/codemirror/tablev2/inlineCellSurface'
import { tableV2HoverControls } from '@latentic/live-markdown-core/codemirror/tablev2/tableV2HoverControls'
import { tableV2Interaction } from '@latentic/live-markdown-core/codemirror/tablev2/tableV2Interaction'
import { tableV2Sync } from '@latentic/live-markdown-core/codemirror/tablev2/tableV2Sync'
import { highlightExtension } from '@latentic/live-markdown-core/codemirror/extensions/highlightExtension'
import { installTaskSorting, sortableMarkers } from './task-sort.ts'
import {
  isBlockRowFullyDone,
  setBlockCollapse,
  setBlockSort,
  taskBlocks,
  toggleTask,
} from '../electron/note-markdown.mjs'
import { captureTaskMotion } from './note-motion.ts'

const localAsset = /^assets\/[a-f0-9]{64}\.(png|jpeg|webp)$/
const markerCache = new WeakMap<Text, ReturnType<typeof sortableMarkers>>()
const blockCache = new WeakMap<Text, Map<number, BlockInfo>>()
function sortable(state: EditorState, marker: number) {
  let markers = markerCache.get(state.doc)
  if (!markers) {
    markers = sortableMarkers(state.doc.toString())
    markerCache.set(state.doc, markers)
  }
  return markers.has(marker)
}
function blocksFor(state: EditorState) {
  let blocks = blockCache.get(state.doc)
  if (!blocks) {
    const docText = state.doc.toString()
    blocks = new Map(
      taskBlocks(docText).flatMap((block) => {
        const collapsedCount = block.collapseDone
          ? block.rows.filter((row) => isBlockRowFullyDone(docText, row)).length
          : 0
        return block.rows.map(
          (row, index) =>
            [
              row.marker,
              {
                block,
                id: block.rows[0].marker,
                first: index === 0,
                last: index === block.rows.length - 1,
                collapsedCount,
              },
            ] as const,
        )
      }),
    )
    blockCache.set(state.doc, blocks)
  }
  return blocks
}

// CodeMirror redraws lines during measurement and viewport changes. Keep
// the hover highlight in the editor's decoration set across those redraws.
const highlightBlock = StateEffect.define<number | undefined>()
const hoveredBlock = StateField.define<{ id?: number; lines: DecorationSet }>({
  create: () => ({ lines: Decoration.none }),
  update(value, tr) {
    if (tr.docChanged) return { lines: Decoration.none }
    for (const effect of tr.effects) {
      if (!effect.is(highlightBlock)) continue
      const id = effect.value
      const rows = id === undefined ? undefined : blocksFor(tr.state).get(id)?.block.rows
      if (!rows) return { lines: Decoration.none }
      const lines = rows.map((row, index) => {
        const first = index === 0 ? ' note-block-first' : ''
        const last = index === rows.length - 1 ? ' note-block-last' : ''
        return Decoration.line({ class: 'note-block-hover' + first + last }).range(tr.state.doc.lineAt(row.start).from)
      })
      return { id, lines: Decoration.set(lines) }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.lines),
})

function buildCollapsedDecorations(state: EditorState) {
  const builder = new RangeSetBuilder<Decoration>()
  const docText = state.doc.toString()
  const starts: number[] = []
  for (const block of taskBlocks(docText)) {
    if (!block.collapseDone) continue
    // Never hide the first row of a block because it hosts the block settings control.
    const visibleAnchor = block.rows.find((row) => !isBlockRowFullyDone(docText, row))
    for (const row of block.rows) {
      if (!isBlockRowFullyDone(docText, row)) continue
      if (!visibleAnchor && row === block.rows[0]) continue
      const firstLine = state.doc.lineAt(row.start).number
      const lastLine = state.doc.lineAt(Math.max(row.start, row.end - 1)).number
      for (let ln = firstLine; ln <= lastLine; ln++) {
        starts.push(state.doc.line(ln).from)
      }
    }
  }
  starts.sort((a, b) => a - b)
  let prev = -1
  for (const from of starts) {
    if (from === prev) continue
    prev = from
    builder.add(from, from, Decoration.line({ class: 'cm-task-collapsed' }))
  }
  return builder.finish()
}

const collapseDonePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = buildCollapsedDecorations(view.state)
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = buildCollapsedDecorations(update.state)
    }
  },
  { decorations: (v) => v.decorations },
)

class NoteImage extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly load: LoadAsset,
    readonly isReadOnly: Option,
  ) {
    super()
  }
  eq(other: NoteImage) {
    return other.src === this.src && other.alt === this.alt
  }
  toDOM(view: EditorView) {
    const container = document.createElement('span')
    container.className = 'cm-note-image note-image-frame'
    if (!localAsset.test(this.src)) {
      container.textContent = `〔${this.alt || '图片'} · 仅显示本笔记附件〕`
      return container
    }
    const saved = getSavedImageWidth(this.src)
    if (saved) container.style.width = saved + 'px'
    const img = document.createElement('img')
    img.alt = this.alt || '截图'
    img.dataset.noteImage = this.src
    img.tabIndex = 0
    img.title = '右键查看大图或复制图片，拖拽右下角等比例缩放'
    const handle = document.createElement('span')
    handle.className = 'note-image-resize-handle'
    handle.title = '拖拽等比例缩放'
    handle.setAttribute('aria-label', '等比例缩放图片')
    handle.addEventListener('pointerdown', (event) => {
      if (this.isReadOnly()) return
      event.preventDefault()
      event.stopPropagation()
      const startX = event.clientX
      const startW = container.getBoundingClientRect().width
      const maxW = Math.max(200, (container.closest('.cm-content')?.clientWidth || innerWidth) - 4)
      let latestW = startW
      container.dataset.resizing = 'true'
      const onMove = (e: PointerEvent) => {
        latestW = Math.max(80, Math.min(maxW, Math.round(startW + (e.clientX - startX))))
        container.style.width = latestW + 'px'
      }
      const onUp = () => {
        delete container.dataset.resizing
        saveImageWidth(this.src, latestW)
        view.requestMeasure()
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    })
    container.append(img, handle)
    this.load(this.src)
      .then((url) => {
        if (!container.isConnected || !/^data:image\/(png|jpeg|webp);base64,/.test(url)) return
        img.onload = () => view.requestMeasure()
        img.src = url
      })
      .catch(() => {
        container.textContent = `〔${this.alt || '图片'} · 附件不可用〕`
      })
    return container
  }
  ignoreEvent() {
    return false
  }
}

class NoteTask extends WidgetType {
  constructor(
    readonly from: number,
    readonly checked: boolean,
    readonly label: string,
    readonly canSort: boolean,
    readonly autoSort: Option,
    readonly block: BlockInfo | undefined,
    readonly isReadOnly: Option,
  ) {
    super()
  }
  eq(other: NoteTask) {
    return (
      other.from === this.from &&
      other.checked === this.checked &&
      other.label === this.label &&
      other.canSort === this.canSort &&
      other.block?.block.mode === this.block?.block.mode &&
      other.block?.block.collapseDone === this.block?.block.collapseDone &&
      other.block?.collapsedCount === this.block?.collapsedCount &&
      other.block?.id === this.block?.id &&
      other.block?.first === this.block?.first &&
      other.block?.last === this.block?.last
    )
  }
  toDOM(view: EditorView) {
    const wrapper = document.createElement('span')
    wrapper.className = 'cm-task-widget'
    wrapper.dataset.noteTaskItem = String(this.from)
    if (this.block) {
      wrapper.dataset.noteBlockGroup = String(this.block.id)
      wrapper.dataset.noteBlockFirst = String(this.block.first)
      wrapper.dataset.noteBlockLast = String(this.block.last)
    }
    {
      const grip = document.createElement('button')
      grip.type = 'button'
      grip.draggable = this.canSort
      grip.className = 'note-task-grip'
      grip.dataset.noteTask = String(this.from)
      grip.title = this.canSort ? '拖动排序，长按或按 Enter 复制任务' : '长按或按 Enter 复制任务'
      grip.setAttribute(
        'aria-label',
        (this.canSort ? '调整任务顺序：' : '复制任务：') +
          (this.label || '待办') +
          (this.canSort ? '。按上下方向键移动，长按或按 Enter 复制' : '。长按或按 Enter 复制'),
      )
      grip.innerHTML =
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><circle cx="9" cy="5" r="1.5"/><circle cx="15" cy="5" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="19" r="1.5"/><circle cx="15" cy="19" r="1.5"/></svg>'
      wrapper.append(grip)
    }
    if (this.block?.first) {
      const mode = this.block.block.mode
      const collapsed = !!this.block.block.collapseDone
      const count = this.block.collapsedCount || 0
      const bar = document.createElement('span')
      bar.className = 'note-block-controls'
      bar.dataset.noteBlock = String(this.from)
      const control = document.createElement('span')
      control.className = 'note-block-mode' + (mode === 'inherit' ? '' : ' customized')
      control.title = '待办块自动排序：' + (mode === 'inherit' ? '跟随全局' : mode === 'on' ? '开启' : '关闭')
      control.innerHTML =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 7h16M4 17h16M8 4v6M16 14v6"/></svg><span></span>'
      control.lastElementChild!.textContent = mode === 'inherit' ? '跟随全局' : mode === 'on' ? '开启' : '关闭'
      const select = document.createElement('select')
      select.setAttribute('aria-label', '待办块排序：' + (this.label || '待办'))
      select.title = control.title
      for (const [value, text] of [
        ['inherit', '跟随全局'],
        ['on', '开启'],
        ['off', '关闭'],
      ])
        select.add(new Option(text, value))
      select.value = mode
      select.addEventListener('mousedown', (event) => event.stopPropagation())
      select.addEventListener('change', (event) => {
        event.stopPropagation()
        if (this.isReadOnly()) {
          select.value = mode
          return
        }
        const result = setBlockSort(view.state.doc.toString(), this.from, select.value)
        if (!result) {
          select.value = mode
          return
        }
        view.dispatch({
          changes: { from: result.from, to: result.to, insert: result.insert },
          userEvent: 'input.format.task',
          annotations: isolateHistory.of('full'),
        })
        requestAnimationFrame(() =>
          view.dom
            .querySelector<HTMLElement>('[data-note-block="' + result.marker + '"] select')
            ?.focus({ preventScroll: true }),
        )
      })
      control.append(select)
      const collapseBtn = document.createElement('button')
      collapseBtn.type = 'button'
      collapseBtn.className = 'note-block-collapse' + (collapsed ? ' active' : '')
      collapseBtn.setAttribute('aria-pressed', String(collapsed))
      collapseBtn.title = collapsed
        ? '点击展开已完成待办（父子均完成才收起）'
        : '收起已完成待办（父子均完成才收起）'
      collapseBtn.textContent = collapsed ? (count > 0 ? `已收起 ${count}` : '收起已开') : '收起已完成'
      collapseBtn.addEventListener('mousedown', (event) => event.stopPropagation())
      collapseBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        if (this.isReadOnly()) return
        const result = setBlockCollapse(view.state.doc.toString(), this.from, !collapsed)
        if (!result) return
        view.dispatch({
          changes: { from: result.from, to: result.to, insert: result.insert },
          userEvent: 'input.format.task',
          annotations: isolateHistory.of('full'),
        })
        requestAnimationFrame(() =>
          view.dom
            .querySelector<HTMLElement>('[data-note-block="' + result.marker + '"] .note-block-collapse')
            ?.focus({ preventScroll: true }),
        )
      })
      bar.append(collapseBtn, control)
      wrapper.append(bar)
    }
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.className = 'cm-task-checkbox'
    input.checked = this.checked
    input.setAttribute('aria-label', (this.checked ? '取消完成 ' : '完成 ') + (this.label || '待办'))
    input.addEventListener('mousedown', (event) => event.stopPropagation())
    input.addEventListener('click', (event) => {
      event.stopPropagation()
      if (this.isReadOnly()) {
        event.preventDefault()
        input.checked = this.checked
        return
      }
      const marker = view.state.sliceDoc(this.from, this.from + 3)
      if (!/^\[[ xX]\]$/.test(marker)) return
      const result = toggleTask(view.state.doc.toString(), this.from + 1, this.autoSort())
      if (!result) return
      const animate = result.moved ? captureTaskMotion(view.dom) : () => {}
      const focused = document.activeElement === input
      view.dispatch({
        changes: { from: result.from, to: result.to, insert: result.insert },
        ...(result.moved ? { selection: { anchor: result.marker + 3 } } : {}),
        userEvent: 'input.format.task',
        annotations: isolateHistory.of('full'),
      })
      animate()
      if (focused)
        requestAnimationFrame(() =>
          view.dom
            .querySelector<HTMLElement>('[data-note-task-item="' + result.marker + '"] .cm-task-checkbox')
            ?.focus({ preventScroll: true }),
        )
    })
    wrapper.append(input)
    return wrapper
  }
  ignoreEvent() {
    return false
  }
}

// Render only local session anchors created by "摘录". Other Markdown links
// keep their original editor behavior. Never navigate the WebView to an URL.
class NoteSource extends WidgetType {
  constructor(
    readonly href: string,
    readonly label: string,
    readonly origin: Identity | undefined,
    readonly jump: Jump,
  ) {
    super()
  }
  eq(other: NoteSource) {
    return this.href === other.href && this.label === other.label &&
      this.origin?.id === other.origin?.id && this.origin?.provider === other.origin?.provider
  }
  toDOM() {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'original'
    button.textContent = this.label + ' ↗'
    button.title = '查看会话原文'
    button.addEventListener('click', () => this.jump(this.href, this.origin))
    return button
  }
}

function liveExtensions(load: LoadAsset, table: InlineCellSurface, autoSort: Option, isReadOnly: Option, jump: Jump) {
  // Keep the table surface so an in-progress cell can be committed on save.
  const tables = {
    name: 'session-note-tables',
    version: '1',
    extensions: [
      tableField,
      EditorView.atomicRanges.of((view) => view.state.field(tableField)),
      armedTableField,
      tableArmedHighlight,
      tableV2Sync(table),
    ],
  }
  const modules = mergeExtensions([tables, highlightExtension])
  return [
    flankingGuard,
    lineKeysKeymap,
    typedMarkers,
    numberEditing,
    continuationIndent,
    fenceAutoCloseKeymap,
    fenceTypeAutoClose,
    fenceTabKeymap,
    keymap.of([
      ...markdownKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      { key: 'Tab', run: () => true, shift: () => true },
    ]),
    markdown({
      base: markdownLanguage,
      addKeymap: false,
      extensions: [{ remove: ['SetextHeading'] }, ...modules.grammar],
    }),
    cursorModelKeymap,
    deleteNormalizerKeymap,
    groupDeleteKeymap,
    selectionSync,
    formatCommandsKeymap,
    blockCommandsKeymap,
    editorBaseTheme,
    markdownDecorationsPlugin,
    collapseDonePlugin,
    hoveredBlock,
    ...modules.extensions,
    nodeRulesFacet.of({
      // Match the existing reader's treatment of HTML and local-only images.
      HTMLBlock: raw('HTML source'),
      HTMLTag: raw('HTML source'),
      CommentBlock: (ctx) =>
        /^<!-- harness-sessions:(?:task-sort=(?:on|off))?(?:[ \t]*task-collapse=(?:on|off))? -->$/.test(
          ctx.state.sliceDoc(ctx.from, ctx.to).trim(),
        )
          ? { paint: 'hide' }
          : { paint: 'none' },
      TaskMarker: (ctx) => {
        for (let node = ctx.node.parent; node; node = node.parent)
          if (node.name === 'Blockquote' || node.name === 'FencedCode' || node.name === 'CodeBlock')
            return { paint: 'none' }
        const checked = /\[[xX]\]/.test(ctx.state.sliceDoc(ctx.from, ctx.to))
        const line = ctx.state.doc.lineAt(ctx.to)
        const label = ctx.state.sliceDoc(ctx.to, line.to).trim().slice(0, 240)
        const spaceFollows = ctx.state.doc.sliceString(ctx.to, ctx.to + 1) === ' '
        return {
          paint: 'widget',
          deco: Decoration.replace({
            widget: new NoteTask(
              ctx.from,
              checked,
              label,
              sortable(ctx.state, ctx.from),
              autoSort,
              blocksFor(ctx.state).get(ctx.from),
              isReadOnly,
            ),
          }),
          ...(spaceFollows ? { atomicTo: ctx.to + 1 } : {}),
        }
      },
      Link: (ctx) => {
        const link = ctx.node.getChild('URL')
        if (!link) return { paint: 'none' }
        const href = ctx.state.sliceDoc(link.from, link.to)
        const match = /^(#source-[af]-[0-9a-f]{64})(?:-(codex|claude|antigravity)-(.+))?$/.exec(href)
        if (!match) return { paint: 'none' }
        let origin: Identity | undefined
        if (match[2]) {
          try {
            origin = { provider: match[2], id: decodeURIComponent(match[3]) }
          } catch {
            return { paint: 'none' }
          }
        }
        const label = ctx.state.sliceDoc(ctx.from, link.from).slice(1, -2) || '回到原文'
        return {
          paint: 'widget',
          deco: Decoration.replace({ widget: new NoteSource(match[1], label, origin, jump) }),
        }
      },
      Image: (ctx) => {
        const url = ctx.node.getChild('URL'),
          label = ctx.node.getChild('LinkLabel')
        if (!url) return { paint: 'none' }
        const src = ctx.state.sliceDoc(url.from, url.to)
        const alt = label ? ctx.state.sliceDoc(label.from + 1, label.to - 1) : ''
        return { paint: 'widget', deco: Decoration.replace({ widget: new NoteImage(src, alt, load, isReadOnly) }) }
      },
    }),
  ]
}

// The table package owns a separate plaintext editor and document-level
// keyboard listeners. CodeMirror's readOnly flag alone cannot disable those.
function interactionMode(table: InlineCellSurface, live: boolean, readOnly: boolean): Extension {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    live && !readOnly ? [tableV2Interaction(table), tableV2HoverControls()] : [],
  ]
}

function syncDocument(view: EditorView, next: string) {
  const current = view.state.doc.toString()
  if (current === next) return
  // Keep selection and history when the host normalizes or reloads a note.
  let from = 0,
    oldEnd = current.length,
    newEnd = next.length
  while (from < oldEnd && from < newEnd && current[from] === next[from]) from++
  while (oldEnd > from && newEnd > from && current[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  view.dispatch({
    changes: { from, to: oldEnd, insert: next.slice(from, newEnd) },
    annotations: Transaction.addToHistory.of(false),
  })
}

export function NoteEditor({
  value,
  readValue,
  mode,
  readOnly = false,
  autoSort,
  onChange,
  onSave,
  onBlur,
  onImage,
  onTableChange,
  onComposition,
  loadAsset,
  onJump,
  editorRef,
}: NoteEditorProps) {
  const parent = useRef<HTMLDivElement>(null)
  const callbacks = {
    readValue,
    readOnly,
    autoSort,
    onChange,
    onSave,
    onBlur,
    onImage,
    onTableChange,
    onComposition,
    loadAsset,
    onJump,
  }
  const latest = useRef(callbacks)
  latest.current = callbacks
  const modes = useRef(new Compartment())
  const roCompartment = useRef(new Compartment())
  const viewRef = useRef<NoteView>(null)
  const [selectionTick, setSelectionTick] = useState(0)
  const table = useRef<InlineCellSurface>(null)
  if (!table.current) table.current = new InlineCellSurface()
  const extensions = useRef<Record<'live' | 'source', Extension> | null>(null)
  if (!extensions.current) {
    extensions.current = {
      live: liveExtensions(
        (src) => latest.current.loadAsset(src),
        table.current,
        () => latest.current.autoSort === true,
        () => latest.current.readOnly === true,
        (href, origin) => latest.current.onJump(href, origin),
      ),
      source: [markdown({ base: markdownLanguage }), keymap.of([...defaultKeymap, ...historyKeymap])],
    }
  }
  useLayoutEffect(() => {
    const view: NoteView = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          EditorView.lineWrapping,
          placeholder('记录决定、下一步或暂缓原因…\n\n输入 - [ ] 添加待办，或粘贴截图'),
          EditorView.contentAttributes.of({ 'aria-label': 'Markdown 笔记', spellcheck: 'false', tabindex: '0' }),
          modes.current.of(extensions.current![mode]),
          roCompartment.current.of(interactionMode(table.current!, mode === 'live', readOnly)),
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-s',
                preventDefault: true,
                run: () => {
                  if (!latest.current.readOnly) latest.current.onSave()
                  return true
                },
              },
            ]),
          ),
          EditorView.domEventHandlers({
            paste(event) {
              if (latest.current.readOnly) return false
              const image = Array.from(event.clipboardData?.files || []).find((f) => f.type.startsWith('image/'))
              if (!image) return false
              event.preventDefault()
              latest.current.onImage(image)
              return true
            },
            drop(event) {
              if (latest.current.readOnly) return false
              const image = Array.from(event.dataTransfer?.files || []).find((f) => f.type.startsWith('image/'))
              if (!image) return false
              event.preventDefault()
              latest.current.onImage(image)
              return true
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) latest.current.onChange(update.state.doc.toString())
            if (update.selectionSet || update.docChanged || update.geometryChanged) setSelectionTick((n) => n + 1)
          }),
        ],
      }),
    })
    view.commitNoteTable = (restore) => {
      const active = table.current!.active()
      if (!active) return
      const at = table.current!.anchor()
      const keep = restore && document.activeElement === table.current!.editingElement()
      table.current!.commit(view)
      if (keep && at !== null) table.current!.begin(view, at, active.ref, active.caret)
    }
    viewRef.current = view
    editorRef.current = view
    const highlight = (id?: number) => {
      const active = view.state.field(hoveredBlock, false)
      if (active && active.id !== id) view.dispatch({ effects: highlightBlock.of(id) })
    }
    const hover = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !view.state.field(hoveredBlock, false)) return
      const group = event.target.closest<HTMLElement>('[data-note-block-group]')?.dataset.noteBlockGroup
      if (group !== undefined) return highlight(Number(group))
      let id: number | undefined
      if (event.target.closest('.cm-line')) {
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
        if (pos !== null) {
          for (const info of blocksFor(view.state).values()) {
            if (info.first && info.block.rows.some((row) => pos >= row.start && pos <= row.end)) id = info.id
          }
        }
      }
      highlight(id)
    }
    const leave = () => highlight()
    view.dom.addEventListener('mouseover', hover)
    view.dom.addEventListener('mouseleave', leave)
    const disposeSort = installTaskSorting(parent.current, {
      read: () => view.state.doc.toString(),
      apply: (result) => {
        if (latest.current.readOnly) return
        view.dispatch({
          changes: { from: result.from, to: result.to, insert: result.insert },
          selection: { anchor: result.marker },
          userEvent: 'input.move',
          annotations: isolateHistory.of('full'),
        })
        view.focus()
      },
      rect: (row, handle, el) => {
        const base = el.getBoundingClientRect(),
          first = view.coordsAtPos(row.at),
          last = view.coordsAtPos(row.end, -1)
        return first && last ? { left: base.left, right: base.right, top: first.top, bottom: last.bottom } : base
      },
    })
    return () => {
      view.dom.removeEventListener('mouseover', hover)
      view.dom.removeEventListener('mouseleave', leave)
      disposeSort?.()
      view.commitNoteTable?.(false)
      viewRef.current = null
      editorRef.current = null
      view.destroy()
    }
  }, [])
  useLayoutEffect(() => {
    const view = viewRef.current
    if (view) syncDocument(view, latest.current.readValue())
  }, [value])
  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (readOnly || mode === 'source') view.commitNoteTable?.(false)
    view.dispatch({
      effects: [
        modes.current.reconfigure(extensions.current![mode]),
        roCompartment.current.reconfigure(interactionMode(table.current!, mode === 'live', readOnly)),
      ],
    })
  }, [readOnly, mode])
  return (
    <div
      ref={parent}
      className="note-editor"
      data-readonly={readOnly ? 'true' : 'false'}
      onBlur={(event) => {
        // Moving into a cell and restoring it after save both blur the
        // previous element. Wait until the table has finished committing
        // before checking focus, or the same edit can be applied twice.
        const editor = event.currentTarget
        queueMicrotask(() => {
          if (editor.isConnected && !editor.contains(editor.ownerDocument.activeElement)) latest.current.onBlur()
        })
      }}
      onCompositionStartCapture={() => latest.current.onComposition(true)}
      onCompositionEndCapture={() => latest.current.onComposition(false)}
      onInputCapture={(e) => {
        if (
          !latest.current.readOnly &&
          e.target instanceof Element &&
          e.target.closest('.cm-table-widget [contenteditable]')
        )
          latest.current.onTableChange()
      }}
    >
      <NoteSelectionToolbar viewRef={viewRef} readOnly={readOnly} tick={selectionTick} />
    </div>
  )
}
