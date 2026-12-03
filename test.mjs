import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {createApi} from './api.mjs'
import {connect} from './queue.mjs'
import {oneJob} from './worker.mjs'

test('HTTP acceptance, idempotency, retries, dead letters and stale worker fencing',async()=>{
  const queue = await connect({prefix:'test-'+randomUUID()})
  const api = createApi(queue)
  api.listen(0,'127.0.0.1')
  await once(api,'listening')
  const endpoint = `http://127.0.0.1:${api.address().port}`
  const submit = (id, data) => fetch(endpoint+'/jobs',{method:'POST',headers:{
    'Content-Type':'application/json','Idempotency-Key':id,
  },body:JSON.stringify(data)})
  try {
    const id = randomUUID()
    const content = {text:'one\ntwo',mode:'failOnce'}
    assert.equal((await submit(id,content)).status,202)
    assert.equal((await submit(id,content)).status,200)
    assert.equal((await submit(id,{text:'changed'})).status,409)
    await oneJob(queue)
    assert.equal((await queue.get(id)).state,'retry_wait')
    await wait(300)
    await oneJob(queue)
    const done = await (await fetch(endpoint+'/jobs/'+id)).json()
    assert.equal(done.result.lines,2)
    assert.equal(done.attempts,2)
    assert.equal(done.text,undefined)

    const bad = randomUUID()
    await submit(bad,{text:'invalid fixture',mode:'alwaysFail'})
    await oneJob(queue)
    await wait(300)
    await oneJob(queue)
    await wait(550)
    await oneJob(queue)
    assert.equal((await queue.get(bad)).state,'dead')
    assert.equal((await queue.depths()).dead,1)

    const lost = randomUUID()
    await submit(lost,{text:'claim recovery'})
    const old = await queue.claim(60)
    await wait(90)
    assert.equal(await queue.finish(old,'completed',JSON.stringify({lines:999})),0)
    const next = await queue.claim(1000)
    assert.equal(next.id,lost)
    assert.equal(next.attempts,2)
    assert.equal(await queue.finish(old,'completed',JSON.stringify({lines:999})),0)
    assert.equal(await queue.finish(next,'completed',JSON.stringify({lines:1})),1)
    assert.equal((await queue.get(lost)).result.lines,1)
    assert.match(await (await fetch(endpoint+'/metrics')).text(),/queuepilot_jobs\{state="dead"\} 1/)
  } finally {
    await new Promise(resolve=>api.close(resolve))
    await queue.close()
  }
})

test('public API constrains submissions, preserves replays and caps the active backlog', async () => {
  const queue = await connect({prefix:'public-test-'+randomUUID(),bounded:true})
  const api = createApi(queue,{origin:'https://example.invalid'})
  api.listen(0,'127.0.0.1')
  await once(api,'listening')
  const endpoint = `http://127.0.0.1:${api.address().port}`
  const submit = (id, body, origin = 'https://example.invalid') => fetch(endpoint+'/jobs',{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json','Idempotency-Key':id},
    body:JSON.stringify(body),
  })
  try {
    const id = randomUUID()
    const sample = {scenario:'failOnce'}
    assert.equal((await submit(id,sample,'https://elsewhere.invalid')).status,403)
    assert.equal((await submit(id,{mode:'normal',text:'arbitrary input'})).status,422)
    assert.equal((await submit(id,sample)).status,202)
    const submissions = await Promise.all(Array.from({length:25},() => submit(randomUUID(),{scenario:'normal'})))
    assert.equal(submissions.filter(response => response.status === 202).length,23)
    assert.equal(submissions.filter(response => response.status === 429).length,2)
    assert.equal((await submit(id,sample)).status,200)
    assert.equal((await submit(id,{scenario:'normal'})).status,409)
    assert.equal((await queue.depths()).ready,24)
  } finally {
    await new Promise(resolve => api.close(resolve))
    await queue.close()
  }
})
