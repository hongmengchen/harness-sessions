// Shared by the native UI and the archived Electron runtime.
export type TaskState = 'pending' | 'done' | 'cancelled'
export interface TaskStatus {
  done: boolean
  cancelled?: boolean
}
export interface Task extends TaskStatus {
  start: number
  pos: number
  label: string
}
export interface Row {
  start: number
  end: number
  at: number
  marker: number | null
  label: string
  checked: boolean | null
  cancelled: boolean
  closed: boolean
  signature: string
}
export interface Group {
  at: number
  ordered: boolean
  rows: Row[]
}
export interface Block {
  group: Group
  rows: (Row & { marker: number })[]
  start: number
  end: number
  mode: 'inherit' | 'on' | 'off'
  collapseDone: boolean
  setting?: { from: number; to: number; mode: string; collapseDone: boolean }
}
export interface Edit {
  from: number
  to: number
  insert: string
  marker: number
  body: string
}
export function checklist(body: string): Task[]
export function isPending(task: TaskStatus): boolean
export function taskProgress(items: TaskStatus[]): { done: number; total: number; cancelled: number }
export function taskContent(body: string, marker: number): string | null
export function taskGroups(body: string): Group[]
export function taskBlocks(body: string): Block[]
export function collapsedRows(block: Block): Block['rows']
export function setBlockSort(
  body: string,
  marker: number,
  mode: string,
): (Edit & { mode: string; collapseDone: boolean }) | null
export function setBlockCollapse(
  body: string,
  marker: number,
  collapse: boolean,
): (Edit & { mode: string; collapseDone: boolean }) | null
export function moveTask(body: string, source: number, target: number, side: 'before' | 'after'): Edit | null
export function toggleTask(
  body: string,
  pos: number,
  autoSort?: boolean,
  state?: TaskState,
): (Edit & { unsorted: string; moved: boolean; unsafe?: boolean }) | null
export function normalize(body: string): string
