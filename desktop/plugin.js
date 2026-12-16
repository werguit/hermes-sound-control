/**
 * Sound Control — volume and source picker for Hermes Desktop's turn-completion
 * cue.
 *
 * Hermes' built-in completion chime is a soft Web Audio mix with a fixed
 * master gain; the app exposes no volume control and no way to reuse the
 * Windows notification sound. This plugin plays its own cue on
 * `message.complete`:
 *
 *   - "Windows system sound": the default Windows notification sound is
 *     loaded with one click (C:\Windows\Media\Windows Notify System Generic.wav),
 *     or any other WAV from that folder through the native file dialog — the
 *     dialog opens directly in C:\Windows\Media;
 *   - "My audio file": upload mp3 / wav / ogg / flac / m4a up to 2.5 MB.
 *
 * Every sound is peak-normalised to -1 dBFS before the volume slider is applied,
 * so a quiet system ding and a quiet recording both become usable and the
 * slider means the same thing for every source. Above 100% a soft limiter adds
 * loudness without clipping.
 *
 * The cue also plays when Hermes needs the user (approval, question, connection
 * request): the mute below silences Hermes' own sound for those too.
 *
 * While the plugin has a sound, it turns Hermes' own cues off by setting the
 * app's "Mute interface sounds" preference (the same store the Settings toggle
 * writes). The value to go back to is kept in `ctx.storage`, because the app
 * does not unload plugins on quit: a value held in memory would be lost and the
 * next start would mistake the plugin's own mute for the user's choice.
 *
 * Note: reading the fixed Windows media path and the dialog-chosen file uses
 * the app's `window.hermesDesktop.readFileDataUrl` bridge, because the SDK's
 * `ctx.files` door can only read a folder the user granted through a picker —
 * which asked a casual user to navigate to C:\Windows\Media by hand.
 */

import { Button, ListRow, ToggleRow, usePluginI18n } from '@hermes/plugin-sdk'
import { useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'sound-control'
const DATA_SYSTEM = 'system-sound.txt'
const DATA_CUSTOM = 'custom-sound.txt'
const MAX_CUSTOM_BYTES = 2.5 * 1024 * 1024
const MAX_STORED_CHARS = 3_900_000
const MIN_GAP_MS = 1200
/** Peak after normalisation: -1 dBFS. */
const TARGET_PEAK = 0.89
/** Boost cap, +26 dB: "Windows Ding.wav" peaks at -22.7 dBFS. */
const MAX_NORMALISE = 20
const MAX_VOLUME = 2
/** A cue, not a player: longer files fade out here. */
const MAX_PLAY_SECONDS = 10
const FADE_SECONDS = 0.3
const CONFIG_SCHEMA = 2
const DEFAULTS = { source: 'system', volume: 0.8, systemName: '', customName: '', autoMute: true, attention: true }

const SYSTEM_MEDIA_DIR = 'C:\\Windows\\Media'
const SYSTEM_DEFAULT_PATH = 'C:\\Windows\\Media\\Windows Notify System Generic.wav'
const SYSTEM_DEFAULT_NAME = 'Windows Notify System Generic.wav'

/** The app's own "Mute interface sounds" preference: silences the built-in
 *  completion chime, wake/thinking cues and OS notification sounds. */
const MUTE_KEY = 'hermes.desktop.hapticsMuted'
/** `ctx.storage` key: `{ muted }`, the preference before this plugin set it. */
const MUTE_RECORD = 'muteRestore'

let ctxRef = null
let disposed = false

/* ------------------------------------------------------------------ i18n -- */

const EN = {
  title: 'Notification sound',
  intro:
    'Plays when an agent turn finishes or Hermes needs your answer. Choose a sound and its volume. While this plugin has a sound, it turns Hermes’ own notification sounds off automatically.',
  volume: {
    title: 'Volume',
    description: 'Every sound is first brought to the same peak level. Above 100% it gets louder without clipping.'
  },
  automute: {
    title: 'Mute Hermes’ own sounds',
    description:
      'Silences every Hermes sound, including OS notification sounds, while this plugin has a sound to play.'
  },
  attention: {
    title: 'Play when Hermes needs you',
    description: 'Approvals, questions and connection requests.'
  },
  source: {
    title: 'Sound source',
    system: 'Windows system sound',
    custom: 'My audio file'
  },
  system: {
    current: name => (name ? `Current: ${name}` : 'No system sound chosen yet.'),
    hint: 'The default is loaded with one click; “Other…” opens C:\\Windows\\Media directly.',
    useDefault: 'Default Windows sound',
    other: 'Other from Windows…',
    otherTitle: 'Pick a Windows system sound',
    saved: 'System sound saved.'
  },
  custom: {
    current: name => (name ? `Current: ${name}` : 'No file chosen yet.'),
    pick: 'Choose audio file…',
    hint: 'mp3, wav, ogg, flac, m4a — up to 2.5 MB. Plays for at most 10 seconds.'
  },
  test: 'Test',
  status: { saved: 'Saved.', playing: 'Playing…' },
  errors: {
    noSound: 'Choose a sound first.',
    files: 'File access is unavailable in this build.',
    tooBig: 'That file is too large (max 2.5 MB).',
    read: 'Could not read the file.',
    decode: 'This file is not audio Hermes can play.',
    write: 'Could not save the file.',
    play: 'Could not play the sound.',
    notFound: 'Windows’ notification sound was not found on this machine.'
  }
}

const RU = {
  title: 'Звук уведомлений',
  intro:
    'Играет, когда агент завершает ход или Hermes ждёт вашего ответа. Выберите звук и громкость. Пока у плагина выбран звук, он сам выключает встроенные звуки уведомлений Hermes.',
  volume: {
    title: 'Громкость',
    description: 'Все звуки сначала приводятся к одному пиковому уровню. Выше 100% — громче, но без искажений от перегрузки.'
  },
  automute: {
    title: 'Выключать встроенные звуки Hermes',
    description: 'Глушит все звуки Hermes, включая звук системных уведомлений, пока у плагина есть свой звук.'
  },
  attention: {
    title: 'Играть, когда Hermes ждёт вас',
    description: 'Подтверждения, вопросы и запросы на подключение.'
  },
  source: {
    title: 'Источник звука',
    system: 'Системный звук Windows',
    custom: 'Свой файл'
  },
  system: {
    current: name => (name ? `Сейчас: ${name}` : 'Звук ещё не выбран.'),
    hint: 'Стандартный звук подставляется одной кнопкой; «Другой…» сразу открывает C:\\Windows\\Media.',
    useDefault: 'Стандартный звук Windows',
    other: 'Другой из Windows…',
    otherTitle: 'Выберите системный звук Windows',
    saved: 'Системный звук сохранён.'
  },
  custom: {
    current: name => (name ? `Сейчас: ${name}` : 'Файл ещё не выбран.'),
    pick: 'Выбрать файл…',
    hint: 'mp3, wav, ogg, flac, m4a — до 2,5 МБ. Играет не дольше 10 секунд.'
  },
  test: 'Проверить',
  status: { saved: 'Сохранено.', playing: 'Играет…' },
  errors: {
    noSound: 'Сначала выберите звук.',
    files: 'Доступ к файлам недоступен в этой сборке.',
    tooBig: 'Файл слишком большой (максимум 2,5 МБ).',
    read: 'Не удалось прочитать файл.',
    decode: 'Этот файл не удаётся воспроизвести как звук.',
    write: 'Не удалось сохранить файл.',
    play: 'Не удалось воспроизвести звук.',
    notFound: 'Стандартный звук Windows не найден на этой машине.'
  }
}

const LOCALES = { en: EN, ru: RU }

/* --------------------------------------------------------------- storage -- */

const loadConfig = () => ({ ...DEFAULTS, ...((ctxRef && ctxRef.storage.get('config', {})) || {}) })

const saveConfig = patch => {
  const next = { ...loadConfig(), ...patch }
  ctxRef.storage.set('config', next)
  return next
}

/* -------------------------------------------------------------- auto-mute -- */

function readMuteKey() {
  try {
    return localStorage.getItem(MUTE_KEY)
  } catch {
    return null
  }
}

function writeMuteKey(value) {
  try {
    const old = localStorage.getItem(MUTE_KEY)

    if (value === null) {
      localStorage.removeItem(MUTE_KEY)
    } else {
      localStorage.setItem(MUTE_KEY, value)
    }

    if (typeof window !== 'undefined' && typeof StorageEvent === 'function') {
      window.dispatchEvent(new StorageEvent('storage', { key: MUTE_KEY, oldValue: old, newValue: value }))
    }
  } catch {
    // No storage (browser-hosted preview): the plugin still plays its cue.
  }
}

/** Mute or restore. The record is shared by every window, so the first one to
 *  mute stores the user's value and the first one to unload restores it. */
function applyAutoMute(on) {
  const record = ctxRef.storage.get(MUTE_RECORD, null)
  const muted = readMuteKey() === 'true'

  if (on) {
    if (!record) {
      ctxRef.storage.set(MUTE_RECORD, { muted })
    }

    if (!muted) {
      writeMuteKey('true')
    }

    return
  }

  if (!record) {
    return
  }

  ctxRef.storage.remove(MUTE_RECORD)

  if (muted && !record.muted) {
    writeMuteKey('false')
  }
}

let syncRun = 0

/** Mute Hermes only while the selected source really has a sound: otherwise
 *  nothing at all would play. */
async function syncMute() {
  const run = ++syncRun
  const cfg = loadConfig()
  const on = cfg.autoMute !== false && Boolean(await readSoundData(cfg.source))

  if (!disposed && run === syncRun) {
    applyAutoMute(on)
  }
}

/** 1.0.0 kept the previous mute value in memory only, so after a restart its
 *  own mute is indistinguishable from the user's. Someone who installed this to
 *  hear Hermes better most likely had sounds on: record that. */
function migrateConfig() {
  const stored = ctxRef.storage.get('config', null)

  if (stored && stored.schema !== CONFIG_SCHEMA && stored.autoMute !== false && readMuteKey() === 'true') {
    ctxRef.storage.set(MUTE_RECORD, { muted: false })
  }

  saveConfig({ schema: CONFIG_SCHEMA })
}

/* ----------------------------------------------------------------- audio -- */

let audioCtx = null
/** The decoded current sound: `{ key, buffer, normalise }`. */
let prepared = null
let stopPlaying = null

function getAudioContext() {
  if (typeof window === 'undefined') {
    return null
  }

  try {
    if (!audioCtx || audioCtx.state === 'closed') {
      const Ctor = window.AudioContext || window.webkitAudioContext

      if (!Ctor) {
        return null
      }

      audioCtx = new Ctor()
    }

    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {})
    }

    return audioCtx
  } catch {
    return null
  }
}

function dataUrlBytes(dataUrl) {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1))
  const bytes = new Uint8Array(binary.length)

  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }

  return bytes.buffer
}

/** Decode a data: URL and measure the gain that brings its peak to -1 dBFS. */
async function prepareSound(dataUrl) {
  const ac = getAudioContext()

  if (!ac) {
    throw new Error('no audio context')
  }

  const buffer = await ac.decodeAudioData(dataUrlBytes(dataUrl))
  let peak = 0

  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const samples = buffer.getChannelData(channel)

    for (let i = 0; i < samples.length; i += 1) {
      const value = Math.abs(samples[i])

      if (value > peak) {
        peak = value
      }
    }
  }

  return { buffer, normalise: peak > 0 ? Math.min(MAX_NORMALISE, TARGET_PEAK / peak) : 1 }
}

/** Soft limiter for volumes above 1: lifts the quiet part (about +10 dB at 2)
 *  while the peak stays at TARGET_PEAK. */
function boostCurve(volume) {
  const drive = (volume - 1) * 3
  const curve = new Float32Array(2049)

  for (let i = 0; i < curve.length; i += 1) {
    const x = (i / (curve.length - 1)) * 2 - 1
    curve[i] = (TARGET_PEAK * Math.tanh((drive * x) / TARGET_PEAK)) / Math.tanh(drive)
  }

  return curve
}

async function playPrepared(sound, volume) {
  const ac = getAudioContext()

  if (!ac) {
    throw new Error('no audio context')
  }

  // A source started on a suspended context would sound whenever it resumes.
  if (ac.state !== 'running') {
    await Promise.race([ac.resume(), new Promise(resolve => setTimeout(resolve, 1000))])

    if (ac.state !== 'running') {
      throw new Error('audio context is not running')
    }
  }

  if (disposed) {
    return
  }

  if (stopPlaying) {
    stopPlaying()
  }

  const level = Math.max(0, Math.min(MAX_VOLUME, Number(volume) || 0))
  const source = ac.createBufferSource()
  const gain = ac.createGain()
  source.buffer = sound.buffer
  source.connect(gain)

  const start = ac.currentTime
  const base = Math.min(1, level) * sound.normalise
  gain.gain.setValueAtTime(base, start)

  let output = gain

  if (level > 1) {
    const shaper = ac.createWaveShaper()
    shaper.curve = boostCurve(level)
    gain.connect(shaper)
    output = shaper
  }

  output.connect(ac.destination)
  source.start(start)

  if (sound.buffer.duration > MAX_PLAY_SECONDS) {
    gain.gain.setValueAtTime(base, start + MAX_PLAY_SECONDS - FADE_SECONDS)
    gain.gain.linearRampToValueAtTime(0, start + MAX_PLAY_SECONDS)
    source.stop(start + MAX_PLAY_SECONDS)
  }

  const stop = () => {
    try {
      source.stop()
    } catch {
      // Already stopped.
    }
  }

  stopPlaying = stop
  source.onended = () => {
    output.disconnect()

    if (stopPlaying === stop) {
      stopPlaying = null
    }
  }
}

/* ----------------------------------------------------------------- files -- */

async function readSoundData(source) {
  const files = ctxRef && ctxRef.files

  if (!files) {
    return ''
  }

  const result = await files.readText('data', source === 'custom' ? DATA_CUSTOM : DATA_SYSTEM)

  return result && result.ok ? result.text : ''
}

async function saveSoundData(fileName, dataUrl) {
  const files = ctxRef && ctxRef.files

  if (!files || !dataUrl || dataUrl.length > MAX_STORED_CHARS) {
    return false
  }

  const written = await files.writeText('data', fileName, dataUrl)

  return Boolean(written && written.ok)
}

/** `rev` changes with every saved file, in every window, so the decoded sound
 *  is reused until the user picks another one. */
async function playCurrent(cfg) {
  const key = `${cfg.source}:${(cfg.source === 'custom' ? cfg.customRev : cfg.systemRev) || 0}`

  if (!prepared || prepared.key !== key) {
    const data = await readSoundData(cfg.source)

    if (!data) {
      throw new Error('no sound')
    }

    prepared = { key, ...(await prepareSound(data)) }
  }

  await playPrepared(prepared, cfg.volume)
}

const desktopBridge = () => (typeof window === 'undefined' ? undefined : window.hermesDesktop)

/** Every open window hears the same event; the app's main process picks the
 *  one that sounds. The key is this plugin's own, apart from the built-in cue. */
async function ownsCue() {
  const bridge = desktopBridge()

  if (!bridge || typeof bridge.claimAmbientCue !== 'function') {
    return true
  }

  try {
    return (await bridge.claimAmbientCue(`sound:plugin:${ID}`)) !== false
  } catch {
    return true
  }
}

async function cue() {
  const now = Date.now()
  const last = Number(ctxRef.storage.get('lastPlayed', 0)) || 0

  // abs: a clock set back must not silence the cue until it catches up.
  if (Math.abs(now - last) < MIN_GAP_MS) {
    return
  }

  ctxRef.storage.set('lastPlayed', now)

  if (await ownsCue()) {
    await playCurrent(loadConfig())
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/** Read a file by absolute path through the app's bridge. Used only for the
 *  fixed Windows media path and the file the user just chose in the native
 *  dialog; `ctx.files` cannot read an ungranted path and asking the user to
 *  grant C:\Windows\Media by hand was the wrong UX. */
async function readPathAsDataUrl(path) {
  try {
    const bridge = desktopBridge()

    if (!bridge || typeof bridge.readFileDataUrl !== 'function' || !path) {
      return ''
    }

    const result = await bridge.readFileDataUrl(path)

    return typeof result === 'string' && result.startsWith('data:') ? result : ''
  } catch {
    return ''
  }
}

function baseName(path) {
  const parts = String(path).split(/[\\/]/)

  return parts[parts.length - 1] || SYSTEM_DEFAULT_NAME
}

/* -------------------------------------------------------------------- ui -- */

const control = 'rounded-md border border-border bg-transparent px-2 py-1 text-sm'

function SettingsPage() {
  const t = usePluginI18n(ID)
  const [cfg, setCfg] = useState(loadConfig)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const fileInput = useRef(null)

  const update = patch => {
    setError('')
    setStatus('')
    setCfg(saveConfig(patch))
  }

  /** Check that the sound plays before it replaces the old one: a file that
   *  cannot be decoded would leave Hermes muted and this plugin silent. */
  const storeSound = async (fileName, dataUrl, patch) => {
    if (dataUrl.length > MAX_STORED_CHARS) {
      setError(t('errors.tooBig'))
      return false
    }

    try {
      await prepareSound(dataUrl)
    } catch {
      setError(t('errors.decode'))
      return false
    }

    if (!(await saveSoundData(fileName, dataUrl))) {
      setError(t('errors.write'))
      return false
    }

    update(patch)
    void syncMute()
    return true
  }

  const preview = async () => {
    setError('')
    setStatus(t('status.playing'))

    try {
      await playCurrent(loadConfig())
      setStatus('')
    } catch (err) {
      setStatus('')
      setError(err && err.message === 'no sound' ? t('errors.noSound') : t('errors.play'))
    }
  }

  const loadDefaultSystem = async () => {
    setError('')
    setStatus('')

    const data = await readPathAsDataUrl(SYSTEM_DEFAULT_PATH)

    if (!data) {
      setError(t('errors.notFound'))
      return
    }

    if (await storeSound(DATA_SYSTEM, data, { source: 'system', systemName: SYSTEM_DEFAULT_NAME, systemRev: Date.now() })) {
      setStatus(t('system.saved'))
    }
  }

  const pickOtherSystem = async () => {
    setError('')
    setStatus('')

    const os = ctxRef && ctxRef.os

    if (!os || typeof os.pickOpenPath !== 'function') {
      setError(t('errors.files'))
      return
    }

    const path = await os.pickOpenPath({
      defaultPath: SYSTEM_MEDIA_DIR,
      filters: [{ name: 'WAV', extensions: ['wav'] }],
      title: t('system.otherTitle')
    })

    if (!path) {
      return
    }

    const data = await readPathAsDataUrl(path)

    if (!data) {
      setError(t('errors.read'))
      return
    }

    if (await storeSound(DATA_SYSTEM, data, { source: 'system', systemName: baseName(path), systemRev: Date.now() })) {
      setStatus(t('system.saved'))
    }
  }

  const pickCustomFile = async event => {
    const file = event.target.files && event.target.files[0]

    if (!file) {
      return
    }

    event.target.value = ''
    setError('')
    setStatus('')

    if (file.size > MAX_CUSTOM_BYTES) {
      setError(t('errors.tooBig'))
      return
    }

    let dataUrl = ''

    try {
      dataUrl = await readFileAsDataUrl(file)
    } catch {
      setError(t('errors.read'))
      return
    }

    if (await storeSound(DATA_CUSTOM, dataUrl, { source: 'custom', customName: file.name, customRev: Date.now() })) {
      setStatus(t('status.saved'))
    }
  }

  const toggleAutoMute = on => {
    update({ autoMute: on })
    void syncMute()
  }

  const volumeRow = jsx(ListRow, {
    title: t('volume.title'),
    description: t('volume.description'),
    action: jsxs('div', {
      className: 'flex items-center gap-2',
      children: [
        jsx('input', {
          type: 'range',
          min: '0',
          max: String(MAX_VOLUME),
          step: '0.05',
          'aria-label': t('volume.title'),
          value: cfg.volume,
          onChange: event => update({ volume: Number(event.target.value) })
        }),
        jsx('span', { className: 'w-10 text-right text-sm', children: `${Math.round(cfg.volume * 100)}%` }),
        jsx(Button, { type: 'button', size: 'sm', variant: 'outline', onClick: preview, children: t('test') })
      ]
    })
  })

  const sourceRow = jsx(ListRow, {
    title: t('source.title'),
    action: jsx('select', {
      className: `min-w-56 ${control}`,
      value: cfg.source,
      'aria-label': t('source.title'),
      onChange: event => {
        update({ source: event.target.value })
        void syncMute()
      },
      children: [
        jsx('option', { value: 'system', children: t('source.system') }, 'system'),
        jsx('option', { value: 'custom', children: t('source.custom') }, 'custom')
      ]
    })
  })

  const autoMuteRow = jsx(ToggleRow, {
    label: t('automute.title'),
    description: t('automute.description'),
    checked: cfg.autoMute !== false,
    onChange: toggleAutoMute
  })

  const attentionRow = jsx(ToggleRow, {
    label: t('attention.title'),
    description: t('attention.description'),
    checked: cfg.attention !== false,
    onChange: on => update({ attention: on })
  })

  const systemRow = jsx(ListRow, {
    title: t('system.current', cfg.systemName),
    description: t('system.hint'),
    action: jsxs('div', {
      className: 'flex items-center gap-2',
      children: [
        jsx(Button, {
          type: 'button',
          size: 'sm',
          variant: 'outline',
          onClick: loadDefaultSystem,
          children: t('system.useDefault')
        }),
        jsx(Button, {
          type: 'button',
          size: 'sm',
          variant: 'outline',
          onClick: pickOtherSystem,
          children: t('system.other')
        })
      ]
    })
  })

  const customRow = jsx(ListRow, {
    title: t('custom.current', cfg.customName),
    description: t('custom.hint'),
    action: jsxs('div', {
      className: 'flex items-center gap-2',
      children: [
        jsx('input', {
          ref: fileInput,
          type: 'file',
          accept: 'audio/*',
          className: 'hidden',
          onChange: pickCustomFile
        }),
        jsx(Button, {
          type: 'button',
          size: 'sm',
          variant: 'outline',
          onClick: () => fileInput.current && fileInput.current.click(),
          children: t('custom.pick')
        })
      ]
    })
  })

  return jsxs('div', {
    className: 'flex flex-col gap-3',
    children: [
      jsx('p', { className: 'px-1 text-sm text-muted-foreground', children: t('intro') }),
      volumeRow,
      sourceRow,
      cfg.source === 'system' ? systemRow : customRow,
      attentionRow,
      autoMuteRow,
      status ? jsx('p', { className: 'px-1 text-sm text-muted-foreground', children: status }) : null,
      error ? jsx('p', { className: 'px-1 text-sm text-destructive', children: error }) : null
    ]
  })
}

/* ---------------------------------------------------------------- plugin -- */

const plugin = {
  id: ID,
  name: 'Notification sound',
  description: 'Volume control and sound picker for the turn-completion cue.',
  register(ctx) {
    ctxRef = ctx
    ctx.i18n && ctx.i18n.register(LOCALES)

    migrateConfig()

    ctx.onDispose(() => {
      disposed = true
      applyAutoMute(false)

      if (audioCtx) {
        void audioCtx.close().catch(() => {})
      }
    })

    const play = event => {
      // Replayed: caught up after a reconnect, not news.
      if (event && event.replayed) {
        return
      }

      void cue().catch(err => console.warn('[sound-control] playback failed', err))
    }

    ctx.onEvent('message.complete', event => {
      // The user pressed Stop: they are at the keyboard and know.
      if (event && event.payload && event.payload.status === 'interrupted') {
        return
      }

      play(event)
    })

    // A turn that fails before it starts ends with `error` alone.
    ctx.onEvent('error', event => {
      if (event && event.session_id) {
        play(event)
      }
    })

    for (const type of ['approval.request', 'clarify.request', 'connection.request']) {
      ctx.onEvent(type, event => {
        if (loadConfig().attention !== false) {
          play(event)
        }
      })
    }

    const registerPage = () =>
      ctx.registerSettingsPage &&
      ctx.registerSettingsPage({
        id: 'main',
        title: ctx.i18n && ctx.i18n.t ? ctx.i18n.t('title') : 'Notification sound',
        icon: 'unmute',
        render: () => jsx(SettingsPage, {})
      })

    registerPage()
    ctx.i18n && ctx.i18n.onLocaleChange && ctx.i18n.onLocaleChange(registerPage)

    // First run: pick up the default Windows sound so Test works right away,
    // then mute Hermes' own cues while we have something to play.
    void (async () => {
      const cfg = loadConfig()

      if (cfg.source === 'system' && !(await readSoundData('system'))) {
        const data = await readPathAsDataUrl(SYSTEM_DEFAULT_PATH)

        if (data && !disposed && (await saveSoundData(DATA_SYSTEM, data))) {
          saveConfig({ systemName: SYSTEM_DEFAULT_NAME, systemRev: Date.now() })
        }
      }

      await syncMute()
    })()
  }
}

export default plugin
