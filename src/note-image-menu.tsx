import { Button } from './hd/controls'
import type { Session } from '../v2/api/client'
type ImageIdentity = Pick<Session, 'provider' | 'id' | 'title' | 'workspace'>
type Target = {
  id: number
  image: HTMLImageElement
  src: string
  url: string
  alt: string
  width: number
  height: number
  scope: string
  session: ImageIdentity
  x: number
  y: number
  status: string
  copyStatus?: string
  message?: string
  copyMessage?: string
}
import { invoke } from '../v2/api'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Copy, Check, Maximize2, X } from 'lucide-react'

const asset = /^assets\/[a-f0-9]{64}\.(png|jpeg|webp)$/
const dataImage = /^data:image\/(png|jpeg|webp);base64,/
const maxPixels = 64 * 1024 * 1024,
  maxBytes = 32 * 1024 * 1024
const WIDTHS_KEY = 'hmck-note-image-widths'

export function getSavedImageWidth(src: string) {
  try {
    const map = JSON.parse(localStorage.getItem(WIDTHS_KEY) || '{}')
    const w = Number(map?.[src])
    return Number.isFinite(w) && w >= 80 && w <= 4000 ? Math.round(w) : 0
  } catch {
    return 0
  }
}

export function saveImageWidth(src: string, width: number) {
  if (!asset.test(src || '')) return
  try {
    const map = JSON.parse(localStorage.getItem(WIDTHS_KEY) || '{}')
    const w = Math.max(80, Math.min(4000, Math.round(width)))
    map[src] = w
    localStorage.setItem(WIDTHS_KEY, JSON.stringify(map))
  } catch {}
}

async function pngData(image: HTMLImageElement, url: string) {
  if (
    !image.isConnected ||
    !image.complete ||
    !image.naturalWidth ||
    !image.naturalHeight ||
    image.currentSrc !== url
  )
    throw Error('图片不可用')
  const width = image.naturalWidth,
    height = image.naturalHeight
  if (width > 16384 || height > 16384 || width * height > maxPixels) throw Error('图片尺寸过大')
  const match = dataImage.exec(url)
  if (!match) throw Error('图片不可用')
  if (match[1] === 'png') return url.slice(match[0].length)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw Error('图片不可用')
  context.drawImage(image, 0, 0)
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((value) => (value ? resolve(value) : reject(Error('图片转换失败'))), 'image/png'),
  )
  if (blob.size > maxBytes) throw Error('图片过大')
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(Error('图片读取失败'))
    reader.readAsDataURL(blob)
  })
  if (typeof data !== 'string' || !data.startsWith('data:image/png;base64,')) throw Error('图片转换失败')
  return data.slice('data:image/png;base64,'.length)
}

export function useNoteImageMenu(session: ImageIdentity, scope: string) {
  const [menu, setMenu] = useState<Target | null>(null)
  const [preview, setPreview] = useState<Target | null>(null)
  const panel = useRef<HTMLDivElement>(null),
    serial = useRef(0),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    latest = useRef(scope)
  latest.current = scope
  function close() {
    serial.current++
    clearTimeout(timer.current)
    setMenu(null)
  }
  function closePreview() {
    setPreview(null)
  }
  function dismissWithEscape(event: KeyboardEvent | React.KeyboardEvent) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (preview) {
      closePreview()
      return
    }
    close()
    if (menu?.image.isConnected) menu.image.focus({ preventScroll: true })
  }
  useEffect(() => {
    close()
    closePreview()
  }, [scope])
  useEffect(
    () => () => {
      serial.current++
      clearTimeout(timer.current)
    },
    [],
  )
  useEffect(() => {
    if (!menu) return
    const outside = (e: Event) => {
      if (!(e.target instanceof Node) || !panel.current?.contains(e.target)) close()
    }
    const key = (e: KeyboardEvent) => dismissWithEscape(e)
    const changed = () => close()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key, true)
    document.addEventListener('scroll', changed, true)
    window.addEventListener('resize', changed)
    window.addEventListener('blur', changed)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('scroll', changed, true)
      window.removeEventListener('resize', changed)
      window.removeEventListener('blur', changed)
    }
  }, [menu?.id])
  useEffect(() => {
    if (!preview) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closePreview()
      }
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [preview])
  useLayoutEffect(() => {
    if (!menu || !panel.current) return
    const element = panel.current,
      rect = element.getBoundingClientRect()
    element.style.left = Math.max(4, Math.min(menu.x, innerWidth - rect.width - 4)) + 'px'
    element.style.top = Math.max(4, Math.min(menu.y, innerHeight - rect.height - 4)) + 'px'
    element.querySelector('button')?.focus({ preventScroll: true })
  }, [menu?.id])
  function open(event: React.MouseEvent) {
    const image = event.target
    if (
      !(image instanceof HTMLImageElement) ||
      !asset.test(image.dataset.noteImage || '') ||
      !dataImage.test(image.currentSrc) ||
      !image.naturalWidth
    )
      return
    event.preventDefault()
    event.stopPropagation()
    clearTimeout(timer.current)
    const id = ++serial.current,
      rect = image.getBoundingClientRect()
    setMenu({
      id,
      image,
      src: image.dataset.noteImage!,
      url: image.currentSrc,
      alt: image.alt || '图片',
      width: image.naturalWidth,
      height: image.naturalHeight,
      scope,
      session: { provider: session.provider, id: session.id, title: session.title, workspace: session.workspace },
      x: event.clientX || rect.left,
      y: event.clientY || rect.bottom,
      status: 'ready',
    })
  }
  function openPreview() {
    if (!menu) return
    const snapshot = { ...menu, copyStatus: 'ready', copyMessage: '' }
    close()
    setPreview(snapshot)
  }
  async function copyFrom(target: Target | null, setTarget: 'menu' | 'preview') {
    if (!target || target.status === 'copying' || target.copyStatus === 'copying') return
    const isMenu = setTarget === 'menu'
    if (isMenu) setMenu((v) => (v?.id === target.id ? { ...v, status: 'copying' } : v))
    else setPreview((v) => (v?.id === target.id ? { ...v, copyStatus: 'copying', copyMessage: '' } : v))
    try {
      const data = await pngData(target.image, target.url)
      if (latest.current !== target.scope || !target.image.isConnected || target.image.currentSrc !== target.url)
        return
      await invoke('note-copy-image', target.session, target.src, data)
      if (isMenu) {
        if (serial.current !== target.id) return
        setMenu((v) => (v?.id === target.id ? { ...v, status: 'copied' } : v))
        timer.current = setTimeout(close, 1200)
      } else {
        setPreview((v) => (v?.id === target.id ? { ...v, copyStatus: 'copied' } : v))
        setTimeout(() => setPreview((v) => (v?.id === target.id ? { ...v, copyStatus: 'ready' } : v)), 1400)
      }
    } catch (error) {
      const message = /尺寸过大|图片过大/.test(error instanceof Error ? error.message : String(error))
        ? '图片过大，无法复制'
        : /操作未授权|链接无效/.test(error instanceof Error ? error.message : String(error))
          ? '请更新 HD 或会话工具后重试'
          : '复制失败，请重试'
      if (isMenu) {
        if (serial.current !== target.id) return
        setMenu((v) => (v?.id === target.id ? { ...v, status: 'error', message } : v))
      } else {
        setPreview((v) => (v?.id === target.id ? { ...v, copyStatus: 'error', copyMessage: message } : v))
      }
    }
  }
  const menuPopup =
    menu &&
    createPortal(
      <div ref={panel} className="note-image-menu" role="menu" aria-label="图片操作" onKeyDown={dismissWithEscape}>
        <button type="button" role="menuitem" onClick={openPreview}>
          <Maximize2 size={15} /> 查看大图
        </button>
        <button
          type="button"
          role="menuitem"
          disabled={menu.status === 'copying'}
          onClick={() => copyFrom(menu, 'menu')}
        >
          {menu.status === 'copied' ? <Check size={15} /> : <Copy size={15} />}{' '}
          {menu.status === 'copied' ? '已复制' : menu.status === 'copying' ? '正在复制…' : '复制图片'}
        </button>
        {menu.status === 'error' && <span role="alert">{menu.message}</span>}
      </div>,
      document.body,
    )

  const modal =
    preview &&
    createPortal(
      <div
        className="note-image-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={preview.alt || '查看大图'}
        onClick={closePreview}
      >
        <div className="note-image-modal" onClick={(e) => e.stopPropagation()}>
          <div className="note-image-modal-header">
            <span className="note-image-modal-title">
              {preview.alt || '图片预览'}{' '}
              <small>
                {preview.width} × {preview.height}
              </small>
            </span>
            <div className="note-image-modal-actions">
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={preview.copyStatus === 'copying'}
                onClick={() => copyFrom(preview, 'preview')}
              >
                {preview.copyStatus === 'copied' ? <Check size={15} /> : <Copy size={15} />}
                {preview.copyStatus === 'copied'
                  ? '已复制'
                  : preview.copyStatus === 'copying'
                    ? '正在复制…'
                    : '复制图片'}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                type="button"
                className="note-image-modal-close"
                aria-label="关闭预览"
                title="关闭（Esc）"
                onClick={closePreview}
              >
                <X size={16} />
              </Button>
            </div>
          </div>
          {preview.copyStatus === 'error' && (
            <p className="note-image-modal-error" role="alert">
              {preview.copyMessage}
            </p>
          )}
          <div className="note-image-modal-body">
            <img src={preview.url} alt={preview.alt || '图片预览'} />
          </div>
        </div>
      </div>,
      document.body,
    )

  return {
    open,
    popup: (
      <>
        {menuPopup}
        {modal}
      </>
    ),
  }
}
