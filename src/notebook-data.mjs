export function notebookRows(value) {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return []
  for (const key of ['rows', 'items', 'data', 'value', 'result']) {
    if (Array.isArray(value[key])) return value[key]
  }
  return []
}

export function notebookError(value) {
  if (Array.isArray(value)) return value.find(row => row?.error)?.error || ''
  if (typeof value?.error === 'string') return value.error
  for (const key of ['value', 'result']) {
    if (value?.[key] && typeof value[key] === 'object') return notebookError(value[key])
  }
  return ''
}
