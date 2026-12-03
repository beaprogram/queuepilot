import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { createApi } from './api.mjs'
import { connect } from './queue.mjs'
import { oneJob } from './worker.mjs'

const port = Number(process.env.PORT || 8763)
const site = new URL(process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_ORIGIN || `http://127.0.0.1:${port}`)
const local = site.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(site.hostname)
if (!local && (site.protocol !== 'https:' || !process.env.REDIS_URL?.startsWith('rediss://'))) {
  throw new Error('Hosted QueuePilot requires HTTPS and a TLS REDIS_URL')
}

const assets = new Map()
for (const [path, file, type] of [
  ['/', 'index.html', 'text/html'],
  ['/style.css', 'style.css', 'text/css'],
  ['/app.js', 'app.js', 'text/javascript'],
]) {
  assets.set(path, { type: `${type}; charset=utf-8`, body: await readFile(new URL(`./public/${file}`, import.meta.url)) })
}

const queue = await connect({ prefix: 'qp:public', bounded: true }).catch(error => {
  throw new Error(`QueuePilot could not open its job store (${error.code || error.name})`)
})
const api = createApi(queue, { origin: site.origin, assets })
const shutdown = new AbortController()
const stop = () => shutdown.abort()
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
api.on('error', error => {
  console.error('QueuePilot HTTP server failed', error.code || error.name)
  process.exitCode = 1
  stop()
})
api.listen(port, process.env.HOST || '127.0.0.1')

try {
  let delay = 100
  while (!shutdown.signal.aborted) {
    if (await oneJob(queue)) {
      delay = 100
    } else {
      await wait(delay, undefined, { signal: shutdown.signal })
      delay = Math.min(delay * 2, 1600)
    }
  }
} catch (error) {
  if (!shutdown.signal.aborted) {
    console.error('QueuePilot worker failed', error.code || error.name)
    process.exitCode = 1
  }
} finally {
  await new Promise(resolve => api.close(resolve))
  await queue.close()
}
