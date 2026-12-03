import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'

const site = new URL(process.argv[2] || 'http://127.0.0.1:8763')
if (site.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(site.hostname)) {
  throw new Error('Use the HTTPS site URL.')
}

function request(path, options = {}) {
  return fetch(new URL(path, site), { ...options, signal: AbortSignal.timeout(12000) })
}

let ready = false
for (let attempt = 0; attempt < 7 && !ready; attempt++) {
  try {
    const response = await request('/health')
    ready = response.ok && (await response.json()).status === 'ok'
  } catch {}
  if (!ready) await wait(3000)
}
assert.ok(ready, 'QueuePilot did not become ready.')
const page = await request('/')
assert.equal(page.status, 200)
assert.match(await page.text(), /<title>QueuePilot/)
assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
assert.equal((await request('/app.js')).status, 200)

function submit(scenario, id, origin = site.origin) {
  return request('/jobs', {
    method: 'POST', body: JSON.stringify({scenario}),
    headers: { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': id },
  })
}

assert.equal((await submit('normal', randomUUID(), 'https://example.invalid')).status, 403)
for (const [scenario, state, attempts] of [['normal','completed',1],['failOnce','completed',2],['alwaysFail','dead',3]]) {
  const id = randomUUID()
  const created = await submit(scenario, id)
  assert.equal(created.status, 202)
  assert.equal((await created.json()).id, id)
  assert.equal((await submit(scenario, id)).status, 200)
  let result
  for (let poll = 0; poll < 35; poll++) {
    const response = await request(`/jobs/${id}`)
    assert.equal(response.status, 200)
    result = await response.json()
    if (result.state === 'completed' || result.state === 'dead') break
    await wait(500)
  }
  assert.equal(result.state, state)
  assert.equal(result.attempts, attempts)
  assert.equal(result.text, undefined)
  if (state === 'completed') {
    assert.equal(result.result.lines, 3)
    assert.match(result.result.digest, /^[a-f0-9]{64}$/)
  }
  console.log(`${scenario}: ${state} in ${attempts} attempt(s)`)
}
const metrics = await request('/metrics')
assert.equal(metrics.status, 200)
assert.match(await metrics.text(), /queuepilot_jobs\{state="dead"\} [1-9]/)
console.log('QueuePilot passed hosted assets, readiness, same-origin submission, replays, job processing and live metrics.')
