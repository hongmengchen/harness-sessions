import { useEffect, useState } from 'react'
import { Monitor, Unlink, RefreshCw } from 'lucide-react'
import { invoke } from '../v2/api'
import { NoteMarker, shortNoteId } from './note-marker'
import type { NoteDocument, NoteMember } from '../v2/api/client'

type Peer = { id: string; name: string }
type Shared = { share: string; title: string; writable: boolean; linkId?: string }
type State = {
  enabled: boolean
  warning: string
  peers: Peer[]
  bound: { noteId: string; peer: string; linkId?: string } | null
  grants: (Shared & { peer: string; active: boolean })[]
}
type Props = {
  session: NoteMember
  note: NoteDocument | null
  prepare: () => Promise<{ revision?: string; noteId?: string }>
  onShared: (active: boolean) => void
  onChanged: (bound: boolean) => void
}

export function DeviceNotes({ session, note, prepare, onChanged, onShared }: Props) {
  const [data, setData] = useState<State>()
  const [selected, select] = useState('')
  const [notes, setNotes] = useState<Shared[]>()
  const [title, setTitle] = useState('')
  const [query, search] = useState('')
  const [write, setWrite] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  const peer = data?.peers.find((p) => p.id === selected) ?? data?.peers[0]
  const current = data?.grants.find((g) => g.active && g.peer === peer?.id)
  const canBind = note && !note.body && note.sessions.length <= 1 && !data?.grants.length
  const call = (action: string, payload: object = {}) =>
    invoke('note-connect', action, { provider: session.provider, id: session.id }, { ...payload })

  useEffect(() => {
    let active = true
    call('status').then((res) => {
      if (active) setData(res as unknown as State)
    }).catch((e) => { if (active) report(String(e)) })
    return () => { active = false }
  }, [session.provider, session.id])
  // Refresh labels only. A background update must never reset the selected
  // device, a shared-note search or permission changes being edited.
  useEffect(() => {
    if (!data?.enabled || !data.peers.length) return
    let active = true, reading = false
    async function refreshNames() {
      if (document.hidden || reading) return
      reading = true
      try {
        const { peers } = await call('peers') as unknown as Pick<State, 'peers'>
        if (!active || !Array.isArray(peers)) return
        const names = new Map(peers.map(p => [p.id, p.name]))
        setData(prev => {
          if (!prev || !prev.peers.some(p => names.has(p.id) && names.get(p.id) !== p.name)) return prev
          return { ...prev, peers: prev.peers.map(p => ({ ...p, name: names.get(p.id) ?? p.name })) }
        })
      } catch {
        // Keep the last known names if a service is restarting.
      } finally {
        reading = false
      }
    }
    const timer = window.setInterval(refreshNames, 1000)
    document.addEventListener('visibilitychange', refreshNames)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshNames)
    }
  }, [session.provider, session.id, data?.enabled, data?.peers.length])
  useEffect(() => {
    setTitle(current?.title ?? '')
    setWrite(current?.writable ?? false)
  }, [current, peer?.id])

  async function run(action: string, extra: object = {}) {
    if (busy) return
    setBusy(true)
    report('')
    try {
      const version = ['bind', 'share', 'unbind'].includes(action) ? await prepare() : {}
      const result = await call(action, { peer: peer?.id, ...version, ...extra })
      if (action === 'list') setNotes((result as unknown as {notes: Shared[]}).notes)
      else {
        setData(result as unknown as State)
        if (action === 'bind' || action === 'unbind') onChanged(action === 'bind')
        else {
          onShared((result as unknown as State).grants.some(g => g.active))
          if (action === 'status') setNotes(undefined)
        }
      }
    } catch (e) {
      report(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="note-links device-notes" id="note-panel-links" role="tabpanel" aria-labelledby="note-tab-links">
      <div className="device-heading">
        <Monitor size={15} /> Harness Connect
        {(data?.bound || note?.body.trim()) && <NoteMarker id={data?.bound?.linkId ?? note?.linkId} />}
        <button type="button" disabled={busy} title="刷新设备" onClick={() => run('status')}><RefreshCw size={14}/></button>
      </div>
      {error && <p className="note-link-error" role="alert">{error}</p>}
      {busy && <p role="status">正在处理…</p>}
      {data?.warning && <p className="note-link-error">{data.warning}</p>}
      {data && (!data.enabled || !peer) && <p>在「设备互联」开启连接并完成配对，再刷新设备。</p>}
      {data?.bound ? (
        <>
          <h3>{note?.remote?.title || '已关联远程笔记'}</h3>
          <p>{data.peers.find(p => p.id === data.bound?.peer)?.name || '原设备已移除'} · 解除关联只移除本机引用，源文件保留。</p>
          <button type="button" disabled={busy} onClick={() => run('unbind', {noteId: data.bound?.noteId})}><Unlink size={14}/>解除远程关联</button>
        </>
      ) : data?.enabled && peer && note ? (
        <>
          <label>已配对设备
            <select value={peer.id} disabled={busy} onChange={e => {select(e.target.value);setNotes(undefined);search('');report('')}}>
              {data.peers.map(p => <option key={p.id} value={p.id}>{p.name} · {p.id.slice(0,8)}</option>)}
            </select>
          </label>
          {canBind ? <>
            <p>关联后，在此会话中直接读写对方授权的笔记。请保持源设备的会话服务运行。</p>
            <button type="button" className="device-primary" disabled={busy} onClick={() => run('list')}>{notes ? '刷新共享笔记' : '查看共享笔记'}</button>
            {notes && notes.length > 0 && <input aria-label="搜索共享笔记" placeholder="搜索标题或笔记标识" value={query} onChange={e=>search(e.target.value)}/>}
            {notes && notes.length === 0 && <p>对方尚未向本机共享笔记。</p>}
            {notes?.filter(n=>(n.title+' '+shortNoteId(n.linkId)).toLowerCase().includes(query.trim().toLowerCase())).map(n=>
              <div key={n.share} className="device-line">
                <div><NoteMarker id={n.linkId} />{n.title}<small>{n.writable ? '可编辑' : '只读'}</small></div>
                <button type="button" disabled={busy} onClick={()=>run('bind',{share:n.share})}>关联</button>
              </div>)}
          </> : <>
            <p>本机会话有内容或其他关联。请用空白会话关联远程笔记。</p>
            {note.body.trim() && <>
              <h3>共享当前笔记</h3>
              <p>对方可以阅读整篇正文、摘录及引用图片。会话记录和工作区信息不会随笔记发送。</p>
              <input aria-label="共享标题" placeholder="填写对方可见的标题" maxLength={100} value={title} onChange={e=>setTitle(e.target.value)}/>
              <label className="device-write"><input type="checkbox" checked={write} onChange={e=>setWrite(e.target.checked)}/>允许编辑源文件和勾选待办</label>
              <button type="button" className="device-primary" disabled={busy||!title.trim()} onClick={()=>run('share',{title,writable:write})}>{current?'更新授权':'共享给 '+peer.name}</button>
            </>}
          </>}
        </>
      ) : null}
      {!!data?.grants.length && <h3>已共享</h3>}
      {data?.grants.map(g=><div key={g.share} className="device-line">
        <div>{data.peers.find(p=>p.id===g.peer)?.name || '已移除设备'}<small>{g.title} · {!g.active?'已失效':g.writable?'可编辑':'只读'}</small></div>
        <button type="button" disabled={busy} onClick={()=>run('revoke',{share:g.share})}>取消共享</button>
      </div>)}
    </section>
  )
}
