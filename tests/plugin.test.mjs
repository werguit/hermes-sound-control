// Run: node --test
// Loads desktop/plugin.js with the SDK, storage and Web Audio replaced by fakes.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { beforeEach, test } from 'node:test'

const CONFIG = 'hermes.plugin.sound-control.config'
const source = readFileSync(new URL('../desktop/plugin.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '')
const tick = () => new Promise(resolve => setTimeout(resolve, 10))

let store, files, starts, lastGain, rejectDecode, loads = 0

class FakeAudioContext {
  state = 'running'
  currentTime = 0
  destination = {}

  async decodeAudioData() {
    if (rejectDecode) {
      throw new Error('EncodingError')
    }

    return { numberOfChannels: 1, duration: 1, getChannelData: () => new Float32Array([0, 0.25, -0.1]) }
  }

  createBuffer(_channels, frames, rate) {
    const data = new Float32Array(frames)

    return { numberOfChannels: 1, duration: frames / rate, getChannelData: () => data }
  }

  createBufferSource() {
    return { buffer: null, connect() {}, start: () => starts.push(lastGain), stop() {}, onended: null }
  }

  createGain() {
    return {
      connect() {},
      disconnect() {},
      gain: {
        setValueAtTime: value => (lastGain = value),
        linearRampToValueAtTime() {}
      }
    }
  }

  createWaveShaper() {
    return { curve: null, connect() {}, disconnect() {} }
  }

  async resume() {}
  async close() {}
}

beforeEach(() => {
  store = new Map()
  files = new Map()
  starts = []
  lastGain = null
  rejectDecode = false
  globalThis.window = { AudioContext: FakeAudioContext }
})

/** One window (or one app start) running the plugin. */
async function load() {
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
  await tick()

  return {
    dispose: () => disposers.forEach(fn => fn()),
    emit: async (type, event = {}, { fresh = true } = {}) => {
      if (fresh) {
        store.delete('hermes.plugin.sound-control.lastPlayed')
      }

      listeners[type]({ type, session_id: 's1', payload: {}, ...event })
      await tick()
    }
  }
}

const saveConfig = patch => store.set(CONFIG, JSON.stringify(patch))

test('does not touch the raw bridge or app-wide preferences', () => {
  for (const banned of ['hermesDesktop', 'hapticsMuted', 'claimAmbientCue', 'readFileDataUrl', 'localStorage']) {
    assert.ok(!source.includes(banned), `plugin.js must not use ${banned}`)
  }
})

test('plays the built-in chime out of the box, normalised', async () => {
  const win = await load()
  await win.emit('message.complete')
  assert.equal(starts.length, 1)
  assert.ok(lastGain > 0.8, `gain ${lastGain}`)
  assert.ok(lastGain <= 0.8 * 20, `gain ${lastGain}`)
})

test('plays a stored sound at the normalised volume', async () => {
  files.set('system-sound.txt', 'data:audio/wav;base64,AAAA')
  saveConfig({ source: 'system', systemRev: 1, volume: 0.8 })
  const win = await load()
  await win.emit('message.complete')
  assert.equal(starts.length, 1)
  assert.ok(Math.abs(lastGain - 0.8 * (0.89 / 0.25)) < 1e-9)
})

test('volume above 100% goes through the limiter', async () => {
  saveConfig({ source: 'builtin', volume: 2 })
  const win = await load()
  await win.emit('message.complete')
  assert.equal(starts.length, 1)
  assert.ok(lastGain <= 20)
})

test('plays for completions, failures and the needs-you requests', async () => {
  const win = await load()
  for (const type of ['message.complete', 'error', 'approval.request', 'clarify.request', 'connection.request']) {
    await win.emit(type)
  }
  assert.equal(starts.length, 5)
})

test('stays quiet for replayed events, Stop, no-session errors and a disabled request cue', async () => {
  const win = await load()
  await win.emit('message.complete', { replayed: true })
  await win.emit('approval.request', { replayed: true })
  await win.emit('message.complete', { payload: { status: 'interrupted' } })
  await win.emit('error', { session_id: undefined })
  saveConfig({ attention: false })
  await win.emit('approval.request')
  assert.equal(starts.length, 0)
})

test('a second window does not double-play the same cue', async () => {
  const first = await load()
  const second = await load()

  // Both windows hear the event; the shared lastPlayed clock lets one through.
  first.emit('message.complete', {}, { fresh: false })
  second.emit('message.complete', {}, { fresh: false })
  await tick()
  await tick()
  assert.equal(starts.length, 1)
})

test('a file that cannot be decoded leaves the previous sound playing', async () => {
  files.set('system-sound.txt', 'data:audio/wav;base64,AAAA')
  saveConfig({ source: 'system', systemRev: 1 })
  const win = await load()
  await win.emit('message.complete')
  assert.equal(starts.length, 1)

  // A new save that turns out not to be audio.
  files.set('system-sound.txt', 'data:audio/wav;base64,@@not-base64@@')
  saveConfig({ source: 'system', systemRev: 2 })
  rejectDecode = true
  const warn = console.warn
  console.warn = () => {}
  try {
    await win.emit('message.complete')
  } finally {
    console.warn = warn
  }
  assert.equal(starts.length, 1)
})

test('a custom source with no stored file is silent until a sound is chosen, then built-in plays', async () => {
  saveConfig({ source: 'custom', customName: 'x.mp3', customRev: 1 })
  const win = await load()
  await win.emit('message.complete')
  assert.equal(starts.length, 0)

  saveConfig({ source: 'builtin' })
  await win.emit('message.complete')
  assert.equal(starts.length, 1)
})

test('dispose stops the plugin from playing later events', async () => {
  const win = await load()
  win.dispose()
  await win.emit('message.complete')
  assert.equal(starts.length, 0)
})
