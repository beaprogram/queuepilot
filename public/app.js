const byId = id => document.getElementById(id)
const form = byId('scenarios')
const status = byId('run-status')
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const states = {
  queued: 'Queued', in_progress: 'Processing', retry_wait: 'Waiting for retry',
  completed: 'Completed', dead: 'Sent to the dead-letter queue',
}
let pendingKey

async function refreshMetrics() {
  try {
    const response = await fetch('/metrics', { signal: AbortSignal.timeout(6000) })
    if (!response.ok) throw new Error('Metrics unavailable')
    const body = await response.text()
    for (const name of ['ready', 'inflight', 'delayed', 'dead']) {
      const count = body.match(new RegExp(`queuepilot_jobs\\{state="${name}"\\} (\\d+)`))?.[1]
      byId(name).textContent = count ?? '–'
    }
    byId('metrics-error').hidden = true
  } catch {
    byId('metrics-error').hidden = false
  }
}

function display(job) {
  const state = states[job.state]
  if (status.textContent !== state) status.textContent = state
  byId('job-details').hidden = false
  byId('job-id').textContent = job.id
  byId('attempts').textContent = job.attempts
  byId('result-row').hidden = !(job.result || job.reason)
  byId('job-result').textContent = job.result
    ? `${job.result.lines} lines · SHA-256 ${job.result.digest}`
    : (job.reason || '')
}

async function follow(job) {
  for (let poll = 0; poll < 27; poll++) {
    display(job)
    if (job.state === 'completed' || job.state === 'dead') return
    await wait(500)
    const response = await fetch(`/jobs/${job.id}`, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw new Error('The job is queued. Choose the same sample to check it again.')
    job = await response.json()
  }
  throw new Error('Still processing. Choose the same sample to check it again.')
}

form.addEventListener('submit', async event => {
  event.preventDefault()
  const scenario = event.submitter?.value
  if (!scenario) return
  if (pendingKey?.scenario !== scenario) pendingKey = { scenario, id: crypto.randomUUID() }
  const buttons = [...form.querySelectorAll('button')]
  for (const button of buttons) button.disabled = true
  byId('job-details').hidden = true
  status.textContent = 'Submitting job…'
  try {
    const response = await fetch('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pendingKey.id },
      body: JSON.stringify({ scenario }),
      signal: AbortSignal.timeout(15000),
    })
    const job = await response.json()
    if (!response.ok) throw new Error(job.error || 'The job could not be submitted.')
    await follow(job)
    pendingKey = undefined
  } catch (error) {
    status.textContent = error.name === 'TimeoutError'
      ? 'The request timed out. Choose the same sample to retry.'
      : (error.message || 'Please try again.')
  } finally {
    for (const button of buttons) button.disabled = false
    void refreshMetrics()
  }
})

byId('refresh').addEventListener('click', refreshMetrics)
void refreshMetrics()
