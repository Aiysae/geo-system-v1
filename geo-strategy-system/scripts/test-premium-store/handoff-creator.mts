import assert from "node:assert/strict"
import { once } from "node:events"
const { createBackgroundJob } = await import("../../src/lib/background-jobs")
const { kv } = await import("../../src/lib/kv")

assert.equal(new URL(process.env.DATABASE_URL!).hostname,"127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/premium_test")
assert.equal(new URL(process.env.REDIS_URL!).hostname,"127.0.0.1")
assert.ok(process.send)
const [ownerUserId,clientId,requestId]=process.argv.slice(2)
const set=kv.set.bind(kv)
kv.set=async (key,value,options)=>{
  if (key.startsWith("geo:background-jobs:bgjob_")) {
    const proceed=once(process,"message")
    process.send!({paused:true})
    await proceed
  }
  return set(key,value,options)
}
const made=await createBackgroundJob({ownerUserId,clientId,requestId,kind:"articleGeneration",
  payload:{promptKey:"pitfallGuide",modelProvider:"qwen",model:"qwen-plus"}})
assert.ok(made.ok)
process.send({id:made.job.id},()=>process.exit(0))
