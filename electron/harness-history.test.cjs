const assert = require('node:assert/strict')
const test = require('node:test')
const { createHarnessHistory: createHistory } = require('./harness-history.cjs')
const createHarnessHistory = options => createHistory({
  codexIndex: null, antigravity: { list: async () => ({available: false}) }, ...options
})
const { createProjectIndex } = require('./harness-projects.cjs')

const detect = async name => ({ file: `${name}.exe`, version: '1.2.3' })

test('preserves Codex titles and archived sessions when Claude history is unavailable', async () => {
  const history = createHarnessHistory({
    detect,
    desktopProjects: async () => ({}),
    listCodex: async () => ({
      projects: [], threads: [{
        id: 'thread', name: 'Saved title', preview: 'Old prompt', cwd: 'C:\\project', gitInfo: { branch: 'feature/saved' }, updatedAt: 100, archived: true
      }]
    }),
    readCodex: async (_file, id, cursor) => {
      assert.equal(id, 'thread')
      assert.equal(cursor, 'opaque-cursor')
      return { items: [{ type: 'agentMessage', text: '<b>Saved reply</b>' }], cursor: null }
    },
    loadClaude: async () => { throw new Error('Unavailable') }
  })

  const { providers: [codex, claude] } = await history.list()
  assert.equal(claude.status, 'error')
  assert.equal(claude.version, '1.2.3')
  assert.deepEqual(codex.sessions, [
    { id: 'thread', title: 'Saved title', workspace: 'C:\\project', updatedAt: 100000, archived: true, nativeProject: null, projectId: null, recordedBranch: 'feature/saved' }
  ])
  assert.deepEqual(await history.read('codex', 'thread', 'opaque-cursor'), {
    messages: [{ role: 'assistant', blocks: [{ text: '<b>Saved reply</b>' }] }], cursor: null
  })
  await assert.rejects(history.read('codex', 'unlisted'), /找不到/)
})

test('reads Claude messages with the saved project and advances the offset without duplicates', async () => {
  const session = { sessionId: 'session', cwd: 'C:\\project', summary: 'History title', lastModified: 100000 }
  const transcript = Array.from({ length: 41 }, (_, index) => ({ type: 'user', message: { content: `Message ${index}` } }))
  const sdk = {
    listSessions: async () => [session],
    getSessionInfo: async (id, { dir }) => id === session.sessionId && dir === session.cwd ? session : undefined,
    getSessionMessages: async (id, options) => {
      assert.equal(id, session.sessionId)
      assert.equal(options.dir, session.cwd)
      return transcript.slice(options.offset, options.offset + options.limit)
    }
  }
  const history = createHarnessHistory({
    detect: async name => name === 'claude' ? detect(name) : { error: '未检测到 CLI。' },
    desktopProjects: async () => ({}),
    loadClaude: async () => sdk
  })

  const { providers: [codex, claude] } = await history.list()
  assert.equal(codex.status, 'unavailable')
  assert.equal(claude.sessions[0].title, 'History title')
  const first = await history.read('claude', 'session')
  assert.equal(first.messages.length, 40)
  assert.equal(first.cursor, 40)
  const second = await history.read('claude', 'session', first.cursor)
  assert.deepEqual(second, { messages: [{ role: 'user', blocks: [{ text: 'Message 40' }] }], cursor: null })
  await assert.rejects(history.read('claude', 'session', 'unexpected'), /页码/)
})

test('prefers Codex project IDs and legacy assignments to workdir matching', () => {
  const index = createProjectIndex([
    { id: 'native', name: 'hmck', roots: [{ path: 'C:\\work' }] },
    { id: 'infra', name: '基础设施', roots: [{ path: 'C:\\work\\infra' }] }
  ], {
    projects: { legacy: { name: 'hmck', rootPaths: ['C:\\work'] } },
    mapping: { legacy: 'native' },
    assignments: { saved: { projectId: 'legacy' } },
    projectless: ['loose']
  })
  assert.deepEqual(index.projects.map(project => project.name), ['hmck', '基础设施'])
  assert.equal(index.projectFor('codex', { id: 'saved', workspace: 'D:\\isolated-checkout' }), 'codex:native')
  assert.equal(index.projectFor('codex', { id: 'loose', workspace: 'C:\\work' }), 'unassigned')
  assert.equal(index.projectFor('codex', { id: 'loose', workspace: '', nativeProject: 'native' }), 'codex:native')
  assert.equal(index.projectFor('claude', { workspace: 'c:/work/INFRA/subdir' }), null)
  assert.equal(index.projectFor('claude', { workspace: 'C:\\work-other' }), null)
})

test('the final-message view keeps the human prompt and confirmed replies only', async () => {
  const transcript = [
    { type: 'user', message: { content: '<system-reminder>Internal notice</system-reminder>\nPrompt' } },
    { type: 'user', message: { content: 'This session is being continued from a previous conversation that ran out of context. Tool summary follows.' } },
    { type: 'user', message: { content: '<task-notification>Background process done</task-notification>' } },
    { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Progress' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'Output' }] } },
    { type: 'assistant', parent_agent_id: 'agent', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Subagent result' }] } },
    { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'Thinking' }, { type: 'text', text: 'Done' }] } }
  ]
  const history = createHarnessHistory({
    detect,
    desktopProjects: async () => ({}),
    listCodex: async () => ({ projects: [], threads: [{ id: 'thread' }] }),
    readTurns: async () => ({ cursor: null, turns: [
      { status: 'completed', items: [
        { type: 'userMessage', content: [{ type: 'text', text: '<environment_context>workdir</environment_context>' }, { type: 'text', text: 'Prompt' }] },
        { type: 'agentMessage', phase: 'commentary', text: 'Progress' },
        { type: 'commandExecution', command: 'git status' },
        { type: 'agentMessage', phase: 'partial_answer', text: 'Partial' },
        { type: 'agentMessage', phase: 'final_answer', text: 'Done' }
      ] },
      { status: 'completed', items: [{ type: 'agentMessage', phase: null, text: 'Legacy' }] },
      { status: 'inProgress', items: [{ type: 'agentMessage', phase: null, text: 'Still working' }] }
    ] }),
    loadClaude: async () => ({
      listSessions: async () => [{ sessionId: 'session' }], getSessionInfo: async () => ({}), getSessionMessages: async () => transcript
    })
  })
  await history.list()
  const texts = data => data.messages.flatMap(message => message.blocks.map(block => block.text))
  assert.deepEqual(texts(await history.read('codex', 'thread', null, true)), ['Prompt', 'Done', 'Legacy'])
  assert.deepEqual(texts(await history.read('claude', 'session', null, true)), ['Prompt', 'Done'])
})

test('reports linked Git worktrees and distinguishes live processes from historical turns', async () => {
  const gotDir = 'C:\\worktrees\\feature'
  const history = createHarnessHistory({
    detect,
    desktopProjects: async () => ({}),
    listCodex: async () => ({ projects: [], threads: [{ id: 'thread', cwd: gotDir }] }),
    codexState: async () => ({ status: { type: 'notLoaded' }, turn: 'interrupted' }),
    loadClaude: async () => ({ listSessions: async () => [{ sessionId: 'session', cwd: 'C:\\origin' }], getSessionInfo: async () => ({ fileSize: 30, lastModified: 101 }) }),
    claudeAgents: async () => [{ sessionId: 'session', status: 'busy', kind: 'background', pid: 42, cwd: gotDir }],
    git: async (directory, args) => {
      assert.equal(directory, gotDir)
      return args[0] === 'rev-parse' ? `${gotDir}\nC:\\origin\\.git\\worktrees\\feature\nC:\\origin\\.git` : 'refs/heads/feature'
    }
  })
  await history.list()
  const codex = await history.inspect('codex', 'thread')
  const claude = await history.inspect('claude', 'session')
  assert.equal(codex.live, 'unknown')
  assert.equal(codex.turn, 'interrupted')
  assert.equal(claude.live, 'working')
  assert.equal(claude.process.alive, true)
  assert.equal(claude.revision, '30:101')
  assert.deepEqual(claude.worktree, { linked: true, root: gotDir, branch: 'feature' })
})

test('distinguishes detached worktrees from session-recorded branches', async () => {
  const detached = 'C:\\worktrees\\detached'
  const commit = 'a'.repeat(40)
  const history = createHarnessHistory({
    detect,
    desktopProjects: async () => ({}),
    listCodex: async () => ({ projects: [], threads: [{ id: 'thread', cwd: detached, gitInfo: { branch: 'old/codex' } }] }),
    codexState: async () => ({ recordedBranch: 'history/codex' }),
    loadClaude: async () => ({ listSessions: async () => [{ sessionId: 'session', cwd: 'C:\\removed', gitBranch: 'history/claude' }], getSessionInfo: async () => ({}) }),
    claudeAgents: async () => [],
    git: async (directory, args) => {
      if (directory !== detached || args[0] === 'symbolic-ref') throw new Error('No branch')
      if (args[1] === '--verify') return commit
      return `${detached}\nC:\\main\\.git\\worktrees\\detached\nC:\\main\\.git`
    }
  })

  await history.list()
  const codex = await history.inspect('codex', 'thread')
  assert.equal(codex.recordedBranch, 'history/codex')
  assert.deepEqual(codex.worktree, { root: detached, linked: true, branch: '', commit })
  const claude = await history.inspect('claude', 'session')
  assert.equal(claude.recordedBranch, 'history/claude')
  assert.equal(claude.worktree, null)
})

test('surfaces Codex file changes and Claude tool output as expandable activity', async () => {
  const history = createHarnessHistory({
    detect,
    desktopProjects: async () => ({}),
    listCodex: async () => ({ projects: [], threads: [{ id: 'thread' }] }),
    readCodex: async () => ({ items: [
      { type: 'agentMessage', phase: 'commentary', text: 'Progress' },
      { type: 'fileChange', changes: [{ path: 'src/app.js', diff: '+new line' }] },
      { type: 'agentMessage', phase: 'final_answer', text: 'Done' }
    ] }),
    loadClaude: async () => ({ listSessions: async () => [{ sessionId: 'session' }], getSessionInfo: async () => ({}), getSessionMessages: async () => [
      { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Progress' }, { type: 'tool_use', name: 'Read', input: {} }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'Output' }, { type: 'text', text: 'Follow-up' }] } },
      { type: 'assistant', message: { stop_reason: 'end_turn', content: 'Done' } }
    ] })
  })

  await history.list()
  const codex = await history.read('codex', 'thread')
  assert.deepEqual(codex.messages.map(message => message.role), ['activity', 'activity', 'assistant'])
  assert.deepEqual(codex.messages[1].blocks, [{ label: 'src/app.js', text: '+new line', kind: 'diff' }])
  const claude = await history.read('claude', 'session')
  assert.deepEqual(claude.messages.map(message => message.role), ['activity', 'activity', 'user', 'assistant'])
  assert.equal(claude.messages[1].blocks[0].text, 'Output')
})

test('loads the entire Claude catalog independently of Codex pagination', async () => {
  const claudeCalls = []
  const allClaude = Array.from({ length: 30 }, (_, i) => ({ sessionId: `claude-${i}`, summary: `Session ${i}`, lastModified: 2000 - i }))
  const old = { id: 'old', name: 'Already listed', updatedAt: 100 }
  const arriving = { id: 'new', name: 'Created after opening the list', updatedAt: 200 }
  const archived = { id: 'archived', name: 'Archived session', updatedAt: 50, archived: true }
  const codexCursor = { active: 'older', archived: null }
  const history = createHarnessHistory({
    detect,
    desktopProjects: async () => ({}),
    listCodex: async () => ({ projects: [], threads: [old], cursor: codexCursor }),
    recentCodex: async () => ({ sessions: [arriving, old] }),
    moreCodex: async (_file, cursor) => {
      assert.deepEqual(cursor, codexCursor)
      return { sessions: [archived], cursor: null }
    },
    readCodex: async (_file, id) => ({ items: [{ type: 'agentMessage', text: id }], cursor: null }),
    loadClaude: async () => ({ listSessions: async ({ offset, limit }) => {
      claudeCalls.push({ offset, limit })
      return allClaude.slice(offset, limit == null ? undefined : offset + limit)
    } })
  })

  const { providers: [codex, claude] } = await history.list()
  assert.deepEqual(codex.sessions.map(session => session.id), ['old'])
  assert.equal(claude.sessions.length, 30)
  assert.deepEqual(claudeCalls, [{ offset: 0, limit: undefined }])
  const recent = await history.recent()
  assert.deepEqual(recent.sessions.map(session => session.id), ['new', 'old'])
  assert.equal((await history.read('codex', 'new')).messages[0].blocks[0].text, 'new')
  assert.equal((await history.more('codex', codex.cursor)).sessions[0].archived, true)
  assert.equal(claude.sessions.at(-1).id, 'claude-29')
  assert.equal(claude.cursor, null)
})

test('finds old Claude projects without borrowing the name of a parent Codex project', async () => {
  const allClaude = Array.from({ length: 242 }, (_, i) => ({
    sessionId: `session-${i}`, summary: `Session ${i}`, cwd: i === 241 ? 'C:\\infra\\services' : 'C:\\other', lastModified: 500 - i
  }))
  const history = createHarnessHistory({
    detect,
    desktopProjects: async () => ({}),
    listCodex: async () => ({ projects: [{ id: 'infra', name: '基础设施', roots: [{ path: 'C:\\infra' }] }], threads: [] }),
    loadClaude: async () => ({ listSessions: async ({ offset, limit }) => allClaude.slice(offset, limit == null ? undefined : offset + limit) })
  })

  const { providers: [codex, claude] } = await history.list()
  assert.deepEqual(codex.projects.map(p => p.name), ['基础设施'])
  assert.deepEqual(claude.projects.map(p => p.name), ['other', 'services'])
  assert.equal(claude.sessions.length, 242)
  assert.deepEqual(await history.more('claude', null, '基础设施'), { sessions: [], cursor: null })
  const second = await history.more('claude', null, 'services')
  assert.deepEqual(second.sessions.map(session => session.id), ['session-241'])
  assert.equal(second.cursor, null)
})
