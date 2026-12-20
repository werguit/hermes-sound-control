# sound-control

Volume control and sound picker for the Hermes Desktop completion cue.

Hermes' built-in completion chime is a soft Web Audio mix with a fixed master
gain: there is no volume slider and no way to reuse the Windows notification
sound. This desktop plugin plays its own cue on `message.complete`, `error` and
the needs-you requests:

- **Built-in chime** — a short two-note chime synthesised with Web Audio. Works
  on first start with no file access at all, so **Test** plays right away.
- **Windows system sound** — choose the folder with the sounds (usually
  `C:\Windows\Media`; in the dialog press Ctrl+L, paste the path, Enter), the
  plugin lists its `.wav` files, you pick one and it stores a copy in its own
  data folder and gives the folder grant back.
- **My audio file** — upload an `mp3`, `wav`, `ogg`, `flac` or `m4a` file up to
  2.5 MB.
- **Volume** — 0–200%. Every sound is peak-normalised to −1 dBFS before the
  slider is applied (boost capped at +26 dB), so the slider means the same thing
  for every source. Above 100% a soft limiter adds loudness without clipping.
- **Play when Hermes needs you** (on by default) — the cue also plays for
  approvals, questions and connection requests.

Sounds longer than 10 seconds fade out. A turn you stop yourself plays nothing.

The plugin does not change the app's own settings. Turn Hermes' built-in
completion sound off once in **Settings → Notifications → Completion Sound →
None**; the plugin's settings page reminds you. Until then both cues play.

## Requirements

- Hermes Desktop 1.0.0 or newer (`ctx.storage`, `ctx.i18n`, `ctx.files`,
  `ctx.onEvent` and `ctx.registerSettingsPage` from the desktop plugin SDK).

## Install

Until the plugin is in the Hermes catalog, copy `desktop/plugin.js` into your
desktop-plugins folder:

```
<HERMES_HOME>/desktop-plugins/sound-control/plugin.js
```

The app hot-reloads the file. Open **Settings → Plugins → Notification sound**
to change the sound or the volume.

## How it works

- Subscribes to `message.complete`, `error`, `approval.request`,
  `clarify.request` and `connection.request` through `ctx.onEvent`. Events
  replayed after a reconnect are ignored; a stopped turn is quiet; cues closer
  than 1200 ms merge into one.
- Every open window hears the same event, so the cue keeps a shared `lastPlayed`
  timestamp in `ctx.storage` (one store for all windows) and a second window
  lets the first one's cue through.
- Sounds are decoded with Web Audio once and reused until you pick another. A
  file that cannot be decoded is refused before it replaces the current sound.
- The built-in chime is synthesised at runtime (two decaying sine notes) — no
  bundled audio, so no third-party sound licence.
- Config lives in `ctx.storage` under `config`; sound files live in the
  plugin's data folder as data URLs (`system-sound.txt`, `custom-sound.txt`).
- A Windows sound is imported through the SDK's granted-folder door:
  `ctx.files.requestFolder()` → `ctx.files.list()` → `ctx.files.readDataUrl()`.
  The grant is released right after the import (or when the source changes), so
  the plugin keeps access to nothing but its own data folder.
- UI copy ships in English and Russian; the app's language picks the bundle.

## Notes

- Everything goes through the desktop plugin SDK: no `window.hermesDesktop`
  bridge calls, no writes to app-wide preferences, no DOM queries, no network
  calls, no agent tools, no Python half.
- The SDK's folder picker opens where the file dialog was last used; the
  settings page tells the user to paste `C:\Windows\Media` into its address bar
  (Ctrl+L).
- While Hermes' own sounds are on, the built-in chime and this plugin's cue both
  play; turning the built-in one to None is a one-time manual step.

## Screenshots

`docs/screenshot.png` (English) and `docs/screenshot-ru.png` (Russian) are
rendered from the HTML mockups in `docs/` — a mock of the plugin's settings
page, not a capture of a live session. No personal data is in them.

## Tests

```
node --test
```

## License

MIT
