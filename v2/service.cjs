const path = require('node:path')
const backend = require('../electron/backend.cjs')
const { createSessionAlerts } = require('../electron/session-alerts.cjs')

require('./server.cjs').run({
  root: path.resolve(__dirname, '..'),
  start: async ctx => {
    // HD owns the clock. No watcher or database access on service startup.
    const poll = createSessionAlerts(ctx.dir)
    ctx.handle('session.alerts', (_, sinceMs) => poll(sinceMs))
    return backend.start({ ...ctx, generation: 2 })
  }
})
