const test = require("node:test")
const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const { createUpdateController } = require("../src/update-controller.cjs")

function fixture(enabled = true) {
  const updater = new EventEmitter(), events = [], notices = [], counts = { checks:0, downloads:0, installs:0 }
  updater.checkForUpdates = async () => { counts.checks++; updater.emit("update-available", {version:"1.0.2"}) }
  updater.downloadUpdate = async () => { counts.downloads++ }
  const controller = createUpdateController({ updater, enabled, emit:s=>events.push(s.status), notify:(...e)=>notices.push(e) })
  return { updater, controller, counts, events, notices }
}

test("discovery notifies before download; later, explicit download, no auto-install or quit", async () => {
  const { updater:u, controller:c, counts, notices } = fixture()
  assert.equal(u.autoDownload,false); assert.equal(u.autoInstallOnAppQuit,false)
  await c.check();assert.equal(c.get().status,"available"); assert.equal(counts.downloads,0)
  assert.deepEqual(notices,[["available","1.0.2"]]); c.later();assert.equal(c.get().status,"deferred")
  await c.check({background:true});assert.equal(notices.length,1)
  await Promise.all([c.download(),c.download()]);assert.equal(counts.downloads,1)
  u.emit("download-progress",{percent:44.9});assert.equal(c.get().percent,45)
  u.emit("update-downloaded",{version:"1.0.2"});assert.equal(c.get().status,"ready")
  assert.equal(notices.length,2);assert.equal(counts.installs,0)
  await c.install(()=>false,()=>{counts.installs++});assert.equal(c.get().status,"ready")
  await Promise.all([c.install(()=>true,()=>{counts.installs++}), c.install(()=>true,()=>{counts.installs++})])
  assert.equal(counts.installs,1);assert.equal(c.get().status,"installing")
})

test("fresh failure, download failure and install rejection have distinct retry actions", async () => {
  const { updater:u, controller:c, counts }=fixture()
  const check=u.checkForUpdates;u.checkForUpdates=async()=>{throw Error("offline")}
  await c.check();assert.equal(c.get().action,"check");await c.download();assert.equal(counts.downloads,0)
  u.checkForUpdates=check;await c.check();u.downloadUpdate=async()=>{u.emit("error",Error("offline"));throw Error("offline")}
  await c.download();assert.equal(c.get().action,"download")
  u.downloadUpdate=async()=>u.emit("update-downloaded",{version:"1.0.2"});await c.download();assert.equal(c.get().status,"ready")
  await c.install(()=>true,()=>{throw Error("failed")});assert.equal(c.get().action,"install")
  await c.install(()=>true,()=>counts.installs++);assert.equal(counts.installs,1)
})

test("unpackaged development client and invalid state requests do not touch update feed", async () => {
  const {controller:c,counts}=fixture(false)
  assert.equal((await c.check()).status,"development");await c.download();await c.install(()=>true,()=>counts.installs++)
  assert.deepEqual(counts,{checks:0,downloads:0,installs:0})
  const {controller:b,counts:n}=fixture(true);await b.download();await b.install(()=>true,()=>n.installs++);assert.equal(n.downloads+n.installs,0)
})

test("repeated checks do not replace an in-progress download or pending installation", async () => {
  const {updater:u,controller:c,counts}=fixture()
  await c.check();await c.download();await c.check();assert.equal(counts.checks,1)
  u.emit("update-downloaded",{version:"1.0.2"});await c.check({background:true});assert.equal(counts.checks,1);assert.equal(c.get().status,"ready")
})

test("stale progress without an explicit download does not imply a ready update", async () => {
  const {updater:u,controller:c,notices}=fixture()
  await c.check();u.emit("download-progress",{percent:50});u.emit("update-downloaded",{version:"1.0.2"})
  assert.equal(c.get().status,"available");assert.equal(notices.length,1)
  u.checkForUpdates=async()=>u.emit("update-not-available");await c.check();assert.equal(c.get().status,"current")
})
