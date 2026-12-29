// The source supplies the same opaque link ID to every authorized device.
// Short labels and colors are presentation only, never keys for note writes.
export function noteHue(value: string) {
  let hash = 0
  for (const char of value) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
  return hash % 360
}

export function shortNoteId(id?: string) {
  return id && /^[0-9a-f]{64}$/.test(id) ? '#' + id.slice(0, 8).toUpperCase() : ''
}

export function NoteMarker({ id }: { id?: string }) {
  const label = shortNoteId(id)
  if (!id || !label) return null
  return (
    <code className="note-marker" style={{ '--note-hue': noteHue(id) }} title={'笔记标识 ' + id}
      aria-label={'笔记标识 ' + label}>{label}</code>
  )
}
