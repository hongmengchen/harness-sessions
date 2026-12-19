const newest = (a,b) => (Number.isFinite(b.updatedAt)?b.updatedAt:0)-(Number.isFinite(a.updatedAt)?a.updatedAt:0) || a.key.localeCompare(b.key)

export function pinnedNoteSessions(sessions,notes,settings) {
  if(!settings?.enabled)return []
  const available=new Map(sessions.map(session=>[session.key,session]))
  const pinned=new Map()
  for(const note of notes){
    if(settings.pendingOnly && !note.items.some(item=>!item.done))continue
    const matches=(note.sessions||[note]).map(session=>available.get(session.provider+':'+session.id)).filter(Boolean).sort(newest)
    for(const session of settings.onePerNote?matches.slice(0,1):matches)pinned.set(session.key,session)
  }
  return [...pinned.values()].sort(newest)
}
