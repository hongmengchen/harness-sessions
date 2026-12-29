import type { NoteRow } from '../v2/api/client.ts'

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}

type Entry = Pick<NoteRow, 'id' | 'provider'> & Partial<NoteRow>
function isRow(value: unknown): value is Entry {
  return object(value) && typeof value.id === 'string' && typeof value.provider === 'string'
}

// Older providers wrapped the array. Keep interpreting their errors separately
// so a failed row cannot hide the valid notes from other providers.
export function notebookRows(value: unknown): Entry[] {
  if (Array.isArray(value)) return value.filter(isRow)
  if (object(value)) {
    for (const key of ['rows', 'items', 'data', 'value', 'result']) {
      const rows = value[key]
      if (Array.isArray(rows)) return rows.filter(isRow)
    }
  }
  return []
}

export function notebookError(value: unknown): string {
  if (Array.isArray(value)) return value.find((row) => typeof row?.error === 'string')?.error || ''
  if (!object(value)) return ''
  if (typeof value.error === 'string') return value.error
  for (const key of ['value', 'result']) {
    if (object(value[key])) return notebookError(value[key])
  }
  return ''
}

export function normalizeNotes(value: unknown): NoteRow[] {
  return notebookRows(value)
    .filter((row) => !row.error)
    .map((row) => ({
      ...row,
      title: row.title || row.id,
      workspace: row.workspace || '',
      items: Array.isArray(row.items) ? row.items : [],
      revision: row.revision ?? '',
      noteId: row.noteId || row.provider + ':' + row.id,
    }))
}
