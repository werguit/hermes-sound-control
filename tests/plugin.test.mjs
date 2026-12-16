// Run: node --test
// Loads desktop/plugin.js with the SDK, storage and Web Audio replaced by fakes.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { beforeEach, test } from 'node:test'

const MUTE = 'hermes.desktop.hapticsMuted'
const CONFIG = 'hermes.plugin.sound-control.config'
const source = readFileSync(new URL('../desktop/plugin.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '')
const tick = () => new Promise(resolve => setTimeout(resolve, 10))

let store, files, starts, claims, claimAnswer, loads = 0

class FakeAudioContext {
  state = 'running'
  currentTime = 0
  destination = {}
  async decodeAudioData() {
    return { numberOfChannels: 1, duration: 1, getChannelData: () => new Float32Array([0, 0.25, -0.1]) }
  }
  createBufferSource() {
    return { connect() {}, start: () => starts.push(this.gain), stop() {} }
  }
  createGain() {
    const node = { connect() {}, disconnect() {}, gain: { setValueAtTime: value => (this.gain = value) } }
    return node
  }
  createWaveShaper() {
    return { connect() {}, disconnect() {} }
  }
  async close() {}
}

beforeEach(() => {
  store = new Map()
  files = new Map()
  starts = []
  claims = []
  claimAnswer = true
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key)
  }
  globalThis.StorageEvent = class {}
  globalThis.window = {
    AudioContext: FakeAudioContext,
    dispatchEvent() {},
    hermesDesktop: {
      readFileDataUrl: async () => 'data:audio/wav;base64,AAAA',
      claimAmbientCue: async key => (claims.push(key), claimAnswer)
    }
  }
})

/** One window (or one app start) running the plugin. */
async function load({ settle = true } = {}) {
  const url = `data:text/javascript;base64,${Buffer.from(`${source}\n// ${(loads += 1)}`).toString('base64')}`
  const { default: plugin } = await import(url)
  const disposers = []
  const listeners = {}
  plugin.register({
    onDispose: fn => disposers.push(fn),
    onEvent: (type, fn) => (listeners[type] = fn),
    storage: {
      get: (key, fallback) => JSON.parse(store.get(`hermes.plugin.sound-control.${key}`) ?? 'null') ?? fallback,
      set: (key, value) => store.set(`hermes.plugin.sound-control.${key}`, JSON.stringify(value)),
      remove: key => store.delete(`hermes.plugin.sound-control.${key}`)
    },
    files: {
      readText: async (_folder, name) => (files.has(name) ? { ok: true, text: files.get(name) } : { ok: false }),
      writeText: async (_folder, name, text) => (files.set(name, text), { ok: true })
    }
  })
  if (settle) await tick()
  return {
    dispose: () => disposers.forEach(fn => fn()),
    emit: async (type, event = {}) => {
      store.delete('hermes.plugin.sound-control.lastPlayed')
      listeners[type]({ type, session_id: 's1', payload: {}, ...event })
      await tick()
    }
  }
}

test('mutes while loaded and restores on unload', async () => {
  const win = await load()
  assert.equal(store.get(MUTE), 'true')
  win.dispose()
  assert.equal(store.get(MUTE), 'false')
})

test('restores after an app restart that never unloaded the plugin', async () => {
  await load()
  const restarted = await load()
  restarted.dispose()
  assert.equal(store.get(MUTE), 'false')
})

test('two windows: disabling in both leaves Hermes audible', async () => {
  const first = await load()
  const second = await load()
  first.dispose()
  second.dispose()
  assert.equal(store.get(MUTE), 'false')
})

test("keeps the user's own mute", async () => {
  store.set(MUTE, 'true')
  const win = await load()
  win.dispose()
  assert.equal(store.get(MUTE), 'true')
})

test('repairs the mute left behind by 1.0.0', async () => {
  store.set(MUTE, 'true')
  store.set(CONFIG, JSON.stringify({ systemName: 'x.wav' }))
  const win = await load()
  win.dispose()
  assert.equal(store.get(MUTE), 'false')
})

test('does not mute when the selected source has no sound', async () => {
  store.set(CONFIG, JSON.stringify({ source: 'custom', schema: 2 }))
  await load()
  assert.notEqual(store.get(MUTE), 'true')
})

test('unloading during start does not mute afterwards', async () => {
  const win = await load({ settle: false })
  win.dispose()
  await tick()
  assert.notEqual(store.get(MUTE), 'true')
})

test('plays, normalised, on completion, failure and requests', async () => {
  const win = await load()
  for (const type of ['message.complete', 'error', 'approval.request', 'clarify.request', 'connection.request']) {
    await win.emit(type)
  }
  assert.equal(starts.length, 5)
  assert.ok(Math.abs(starts[0] - 0.8 * (0.89 / 0.25)) < 1e-6)
})

test('stays quiet for replayed events, Stop, and a disabled request cue', async () => {
  const win = await load()
  await win.emit('message.complete', { replayed: true })
  await win.emit('approval.request', { replayed: true })
  await win.emit('message.complete', { payload: { status: 'interrupted' } })
  await win.emit('error', { session_id: undefined })
  store.set(CONFIG, JSON.stringify({ attention: false, schema: 2 }))
  await win.emit('approval.request')
  assert.equal(starts.length, 0)
})

test('stays quiet when another window owns the cue', async () => {
  const win = await load()
  claimAnswer = false
  await win.emit('message.complete')
  assert.equal(claims.length, 1)
  assert.equal(starts.length, 0)
})
