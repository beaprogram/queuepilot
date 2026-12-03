import { createClient } from 'redis'
import { createHash, randomUUID } from 'node:crypto'

const scripts = {
  enqueue: `
    local id, payload, digest = ARGV[1], ARGV[2], ARGV[3]
    local previous = redis.call('HGET', KEYS[1], id)
    if previous then
      local job = cjson.decode(previous)
      if job.digest ~= digest then return {'conflict'} end
      return {'replayed', previous}
    end
    if ARGV[4] == 'true' then
      local accepted = tonumber(redis.call('GET', KEYS[7]) or '0')
      local outstanding = redis.call('LLEN', KEYS[2]) + redis.call('ZCARD', KEYS[3]) + redis.call('ZCARD', KEYS[4])
      if accepted >= 45 or outstanding >= 24 then return {'busy'} end
      if redis.call('HLEN', KEYS[1]) >= 500 then
        local oldest = redis.call('LPOP', KEYS[6])
        if not oldest then return {'busy'} end
        redis.call('HDEL', KEYS[1], oldest)
        redis.call('LREM', KEYS[5], 1, oldest)
      end
      if accepted == 0 then
        redis.call('SET', KEYS[7], 1, 'EX', 60)
      else
        redis.call('INCR', KEYS[7])
      end
    end
    local job = cjson.decode(payload)
    job.id = id
    job.digest = digest
    job.state = 'queued'
    job.attempts = 0
    local value = cjson.encode(job)
    redis.call('HSET', KEYS[1], id, value)
    redis.call('RPUSH', KEYS[2], id)
    return {'created', value}
  `,
  claim: `
    local ts = redis.call('TIME')
    local now = tonumber(ts[1]) * 1000 + math.floor(tonumber(ts[2]) / 1000)
    local function recycle(queue, required)
      local due = redis.call('ZRANGEBYSCORE', queue, '-inf', now, 'LIMIT', 0, 50)
      for _, id in ipairs(due) do
        redis.call('ZREM', queue, id)
        local job = cjson.decode(redis.call('HGET', KEYS[1], id))
        if job.state == required then
          job.token = nil
          if job.attempts >= 3 then
            job.state = 'dead'
            job.reason = 'lease expired after final attempt'
            redis.call('RPUSH', KEYS[5], id)
            if ARGV[3] == 'true' then redis.call('RPUSH', KEYS[6], id) end
          else
            job.state = 'queued'
            redis.call('RPUSH', KEYS[2], id)
          end
          redis.call('HSET', KEYS[1], id, cjson.encode(job))
        end
      end
    end
    recycle(KEYS[3], 'in_progress')
    recycle(KEYS[4], 'retry_wait')
    local id = redis.call('LPOP', KEYS[2])
    if not id then return false end
    local job = cjson.decode(redis.call('HGET', KEYS[1], id))
    job.state = 'in_progress'
    job.token = ARGV[1]
    job.attempts = job.attempts + 1
    redis.call('ZADD', KEYS[3], now + tonumber(ARGV[2]), id)
    local value = cjson.encode(job)
    redis.call('HSET', KEYS[1], id, value)
    return value
  `,
  finish: `
    local id, token, outcome, details = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
    local now_parts = redis.call('TIME')
    local now = tonumber(now_parts[1]) * 1000 + math.floor(tonumber(now_parts[2]) / 1000)
    local existing = redis.call('HGET', KEYS[1], id)
    if not existing then return 0 end
    local job = cjson.decode(existing)
    local expires = tonumber(redis.call('ZSCORE', KEYS[3], id))
    if job.state ~= 'in_progress' or job.token ~= token or not expires or expires <= now then return 0 end
    job.token = nil
    redis.call('ZREM', KEYS[3], id)
    if outcome == 'completed' then
      job.state = 'completed'
      job.result = cjson.decode(details)
    elseif job.attempts < 3 then
      job.state = 'retry_wait'
      redis.call('ZADD', KEYS[4], now + 250 * (2 ^ (job.attempts - 1)), id)
    else
      job.state = 'dead'
      job.reason = details
      redis.call('RPUSH', KEYS[5], id)
    end
    if ARGV[5] == 'true' and (job.state == 'completed' or job.state == 'dead') then
      redis.call('RPUSH', KEYS[6], id)
    end
    redis.call('HSET', KEYS[1], id, cjson.encode(job))
    return 1
  `,
}

export async function connect({ url = process.env.REDIS_URL || 'redis://127.0.0.1:7639', prefix = 'qp', bounded = false } = {}) {
  const socket = { connectTimeout: 3000 }
  const address = new URL(url)
  if (address.protocol === 'rediss:') socket.servername = address.hostname
  const client = createClient({ url, socket })
  client.on('error', () => {})
  await client.connect()
  const keys = ['jobs','ready','leases','delayed','dead','terminal','admissions'].map(key => prefix + ':' + key)
  const execute = (name, ...args) => client.eval(scripts[name], {keys,arguments:args.map(String)})
  return {
    async enqueue(id, payload) {
      const encoded = JSON.stringify(payload)
      const digest = createHash('sha256').update(encoded).digest('hex')
      const [status, record] = await execute('enqueue', id, encoded, digest, bounded)
      return {status, job:record ? JSON.parse(record) : undefined}
    },
    async get(id) {
      const record = await client.hGet(keys[0], id)
      return record ? JSON.parse(record) : undefined
    },
    async claim(lease) {
      const record = await execute('claim', randomUUID(), lease, bounded)
      return record ? JSON.parse(record) : undefined
    },
    finish(job, outcome, detail) { return execute('finish', job.id, job.token, outcome, detail, bounded) },
    async depths() {
      const [ready, inflight, delayed, dead] = await Promise.all([
        client.lLen(keys[1]), client.zCard(keys[2]), client.zCard(keys[3]), client.lLen(keys[4]),
      ])
      return {ready, inflight, delayed, dead}
    },
    ping: () => client.ping(),
    close: () => client.quit(),
  }
}

export function visible(job) {
  if (!job) return undefined
  const {token, digest, text, ...publicData} = job
  return publicData
}
