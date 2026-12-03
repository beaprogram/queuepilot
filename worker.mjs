import { createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { connect } from './queue.mjs'

export async function oneJob(queue, leaseMs = 10000) {
  const job = await queue.claim(leaseMs)
  if (!job) return false
  if (job.workMs) await wait(job.workMs)
  if (job.mode === 'alwaysFail' || (job.mode === 'failOnce' && job.attempts === 1)) {
    await queue.finish(job,'error','synthetic processing failure')
  } else {
    const lines = job.text.split(/\r?\n/).filter(line => line.trim()).length
    const digest = createHash('sha256').update(job.text).digest('hex')
    await queue.finish(job, 'completed', JSON.stringify({lines, digest}))
  }
  return true
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const queue = await connect()
  let stopping = false
  process.on('SIGTERM', () => { stopping = true })
  process.on('SIGINT', () => { stopping = true })
  while (!stopping) {
    if (!(await oneJob(queue))) await wait(100)
  }
  await queue.close()
}
