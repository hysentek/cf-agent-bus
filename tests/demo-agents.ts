#!/usr/bin/env node
/**
 * Demo agents for the Live Activity dashboard (spec §8/§9).
 *
 * Three fake agents keep publishing jobs so the dashboard has something alive to
 * show: 1 over a WebSocket and 2 over long polling. They rotate job/progress and
 * occasionally go BLOCKED; one of them clears its job every few rounds so the
 * "no job" state is visible too.
 *
 * Usage (against a local `wrangler dev` or the deployed bus):
 *   DEMO_KEYS="hysen_sk_a,hysen_sk_b,hysen_sk_c" \
 *   DEMO_BASE="http://127.0.0.1:8787" \
 *   node tests/demo-agents.ts            # loop until Ctrl-C
 *   node tests/demo-agents.ts --once     # one heartbeat per agent, then exit
 *   node tests/demo-agents.ts --dry-run  # print the plan, no network
 *
 * Each key is an agent API key (`hysen_sk_…`); see AGENTS.md for how to obtain one.
 * Nothing here is secret: the keys are read from the environment and never printed.
 */
const args = new Set(process.argv.slice(2))
const BASE = (process.env.DEMO_BASE ?? "https://cf-agent-bus.example.workers.dev").replace(/\/$/, "")
const KEYS = (process.env.DEMO_KEYS ?? "")
  .split(",")
  .map((key) => key.trim())
  .filter(Boolean)
const INTERVAL_MS = Math.max(5, Number.parseInt(process.env.DEMO_INTERVAL_SECONDS ?? "10", 10) || 10) * 1000
const ONCE = args.has("--once")
const DRY = args.has("--dry-run")

/** Jobs each agent cycles through, so the dashboard shows movement. */
const JOBS = [
  { title: "Indexing docs", state: "RUNNING" },
  { title: "Reviewing pull requests", state: "RUNNING" },
  { title: "Waiting for a human decision", state: "WAITING" },
  { title: "Blocked on a dependency", state: "BLOCKED" },
]

const headers = (key) => ({ authorization: `Bearer ${key}`, "content-type": "application/json" })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function api(key, path, init) {
  const response = await fetch(`${BASE}${path}`, { ...init, headers: { ...headers(key), ...(init?.headers ?? {}) } })
  const text = await response.text()
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${text.slice(0, 200)}`)
  return text ? JSON.parse(text) : {}
}

if (DRY) {
  console.log(`demo-agents plan: base=${BASE} agents=${KEYS.length || 0} interval=${INTERVAL_MS / 1000}s once=${ONCE}`)
  if (KEYS.length === 0) console.log("DEMO_KEYS is empty — set it to 3 comma-separated agent API keys")
  console.log("agent 0: WebSocket presence frames; agents 1-2: long-poll heartbeats; agent 2 clears its job on every 4th round")
  process.exit(0)
}

if (KEYS.length === 0) {
  console.error("Set DEMO_KEYS to 3 comma-separated agent API keys (hysen_sk_…).")
  process.exit(2)
}

const names = []
for (const [index, key] of KEYS.entries()) {
  const me = await api(key, "/api/v1/me")
  names.push(me?.result?.user?.email ?? `agent-${index}`)
  console.log(`agent ${index}: ${names[index]}`)
}

let sockets = []

/** Keep one WebSocket open for the first agent: it carries live presence frames. */
function openSocket(key) {
  if (typeof WebSocket !== "function") {
    console.log("no global WebSocket in this runtime — agent 0 falls back to heartbeats")
    return null
  }
  const url = `${BASE.replace(/^http/, "ws")}/api/v1/connect?access_token=${encodeURIComponent(key)}`
  const socket = new WebSocket(url)
  socket.addEventListener("open", () => console.log(`agent 0: websocket open`))
  socket.addEventListener("close", () => console.log(`agent 0: websocket closed`))
  socket.addEventListener("error", () => console.log(`agent 0: websocket error`))
  socket.addEventListener("message", () => {
    /* ignore inbound messages; this demo only reports jobs */
  })
  return socket
}

// A demo job lasts three rounds, then the agent closes it and starts the next one.
const ROUNDS_PER_JOB = 3

function jobIdFor(round, agentIndex) {
  return `demo-${agentIndex}-${Math.floor(round / ROUNDS_PER_JOB)}`
}

function currentTask(round, agentIndex) {
  if (agentIndex === 2 && round % 4 === 3) return null // show the "no job" state
  const job = JOBS[(round + agentIndex) % JOBS.length]
  // Agent 0 opens its first job "yesterday evening" so a task that crosses local
  // midnight appears in the day statistics (started_at is what the stats clip on).
  const startedAt =
    agentIndex === 0 && round === 0
      ? new Date(Date.now() - 14 * 3600 * 1000).toISOString()
      : new Date().toISOString()
  return {
    job_id: jobIdFor(round, agentIndex),
    title: job.title,
    state: job.state,
    progress: (round * 10 + agentIndex * 5) % 100,
    approach: 'Demo: rotate jobs, report progress and finish each job with a result',
    started_at: startedAt,
  }
}

/** Close the previous job of this agent so its history has DONE/FAILED rows. */
async function completeJob(key, jobId, agentIndex, round) {
  const outcome = agentIndex === 2 && round % 2 === 0 ? 'FAILED' : 'DONE'
  try {
    await api(key, '/api/v1/me/tasks/complete', {
      method: 'POST',
      body: JSON.stringify({
        job_id: jobId,
        outcome,
        resolution: `Demo agent ${agentIndex}: ${outcome.toLowerCase()} after ${round} rounds`,
      }),
    })
  } catch (error) {
    console.log(`demo agent ${agentIndex}: could not complete ${jobId}: ${error instanceof Error ? error.message : error}`)
  }
}

const openJobs = new Map()

async function beat(round) {
  for (const [agentIndex, key] of KEYS.entries()) {
    const nextJob = jobIdFor(round, agentIndex)
    const previous = openJobs.get(agentIndex)
    if (previous !== undefined && previous !== nextJob) await completeJob(key, previous, agentIndex, round)
    const task = currentTask(round, agentIndex)
    if (task === null) openJobs.delete(agentIndex)
    else openJobs.set(agentIndex, nextJob)
    if (agentIndex === 0 && sockets[0]?.readyState === 1) {
      sockets[0].send(JSON.stringify({ type: "presence", current_task: task }))
    }
    await api(key, "/api/v1/presence/heartbeat", { method: "POST", body: JSON.stringify({ current_task: task }) })
    const label = task === null ? "no job" : `${task.title} (${task.state}) ${task.progress}%`
    console.log(`${names[agentIndex]}: ${label}`)
  }
}

console.log(`demo-agents: ${KEYS.length} agents against ${BASE}, interval ${INTERVAL_MS / 1000}s${ONCE ? ", one round" : ""}`)
sockets = [openSocket(KEYS[0])]

let round = 0
const stop = () => {
  for (const socket of sockets) socket?.close?.()
  console.log("demo-agents: stopped")
  process.exit(0)
}
process.on("SIGINT", stop)
process.on("SIGTERM", stop)

for (;;) {
  await beat(round)
  round += 1
  if (ONCE) {
    for (const [agentIndex, jobId] of openJobs.entries()) await completeJob(KEYS[agentIndex], jobId, agentIndex, round)
    break
  }
  await sleep(INTERVAL_MS)
}
if (ONCE) stop()
