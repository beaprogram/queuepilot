import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { connect, visible } from './queue.mjs'

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const MODES = new Set(['normal','failOnce','alwaysFail'])

function send(res, status, value) {
  res.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'})
  res.end(JSON.stringify(value))
}

export function createApi(queue) {
  return createServer(async (req,res) => {
    try {
      const path = new URL(req.url, 'http://localhost').pathname
      if (req.method === 'GET' && path === '/health') {
        await queue.ping()
        return send(res,200,{status:'ok'})
      }
      if (req.method === 'GET' && path === '/metrics') {
        const depths = await queue.depths()
        res.writeHead(200,{'Content-Type':'text/plain; version=0.0.4'})
        res.end(Object.entries(depths).map(([key,value])=>`queuepilot_jobs{state="${key}"} ${value}\n`).join(''))
        return
      }
      if (req.method === 'GET' && path.startsWith('/jobs/') && ID.test(path.slice(6))) {
        const job = visible(await queue.get(path.slice(6)))
        return job ? send(res,200,job) : send(res,404,{error:'Job not found'})
      }
      if (req.method === 'POST' && path === '/jobs') {
        if (req.headers['content-type'] !== 'application/json') return send(res,415,{error:'Send application/json'})
        if (Number(req.headers['content-length']) > 4096) return send(res,413,{error:'Payload exceeds 4096 bytes'})
        let size = 0
        const chunks = []
        for await (const chunk of req) {
          size += chunk.length
          if (size > 4096) return send(res,413,{error:'Payload exceeds 4096 bytes'})
          chunks.push(chunk)
        }
        let data
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return send(res,400,{error:'Invalid JSON'}) }
        const id = req.headers['idempotency-key'] || randomUUID()
        const mode = data?.mode ?? 'normal'
        const workMs = data?.workMs ?? 0
        if (!ID.test(id) || typeof data?.text !== 'string' || data.text.length < 1 ||
            data.text.length > 2000 || !MODES.has(mode) || !Number.isInteger(workMs) || workMs < 0 || workMs > 3000) {
          return send(res,422,{error:'Provide text of 1–2000 characters, a valid mode, and workMs from 0 to 3000'})
        }
        const {status,job} = await queue.enqueue(id,{text:data.text,mode,workMs})
        if (status === 'conflict') return send(res,409,{error:'Idempotency key already used for different input'})
        return send(res,status === 'created' ? 202 : 200,visible(job))
      }
      send(res,404,{error:'Not found'})
    } catch (error) {
      console.error(error.code || error.name)
      send(res,503,{error:'Queue is unavailable'})
    }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const queue = await connect()
  const port = Number(process.env.PORT || 8763)
  createApi(queue).listen(port,process.env.HOST || '127.0.0.1',()=>console.log(`QueuePilot API on port ${port}`))
}
