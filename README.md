# sound-control

Volume control and sound picker for the Hermes Desktop turn-completion cue.

Hermes' built-in completion chime is a soft Web Audio mix with a fixed master
gain: there is no volume slider and no way to reuse the Windows notification
sound. This desktop plugin replaces the cue with its own playback:

- **Windows system sound** — one click loads the default Windows notification
  sound (`C:\Windows\Media\Windows Notify System Generic.wav`); **Other from
  Windows…** opens the native file dialog directly in `C:\Windows\Media` so any
  other system WAV can be picked without navigating there by hand.
- **My audio file** — upload an `mp3`, `wav`, `ogg`, `flac` or `m4a` file up to
  2.5 MB.
- **Volume** — 0–200%. Every sound is peak-normalised to −1 dBFS before the
  slider is applied (boost capped at +26 dB), so the slider means the same thing
  for every source. Above 100% a soft limiter adds loudness without clipping.
- **Play when Hermes needs you** (on by default) — the cue also plays for
  approvals, questions and connection requests.
- **Mute Hermes' own sounds** (on by default) — while the selected source has a
  sound, the plugin turns on the app's own *Mute interface sounds* preference.
  That silences every Hermes sound, including OS notification sounds. The
  previous value is restored when the plugin is disabled.

Sounds longer than 10 seconds fade out. A turn you stop yourself plays nothing.

## Requirements

- Hermes Desktop 1.0.0 or newer (uses `ctx.storage`, `ctx.i18n`,
  `ctx.os`, `ctx.files`, `ctx.onEvent` and `ctx.registerSettingsPage` from the
  desktop plugin SDK).

## Install

Until the plugin is in the Hermes catalog, copy `desktop/plugin.js` into your
desktop-plugins folder:

```
<HERMES_HOME>/desktop-plugins/sound-control/plugin.js
```

The app hot-reloads the file. On first load the plugin stores the default
Windows notification sound and mutes Hermes' own cues, so **Test** works right
away. Open **Settings → Plugins → Notification sound** to change the sound or
the volume.

## How it works

- Subscribes to `message.complete`, `error`, `approval.request`,
  `clarify.request` and `connection.request` through `ctx.onEvent`. Events
  replayed after a reconnect are ignored; cues closer than 1200 ms merge.
- With several windows open, Hermes' main process picks the one that plays
  (`claimAmbientCue`).
- Sounds are decoded with Web Audio once and reused until you pick another. A
  file that cannot be decoded is refused before it replaces the current sound.
- Config lives in `ctx.storage` under `config`; sound files live in the
  plugin's data folder as data URLs (`system-sound.txt`, `custom-sound.txt`).
- Auto-mute writes the `hermes.desktop.hapticsMuted` preference through the
  same storage event path the app's Settings toggle uses, so the change applies
  live to every open window. The value to restore is kept in `ctx.storage`, so it
  survives an app restart.
- UI copy ships in English and Russian; the app's language picks the bundle.

## Notes

- Password, secret and vault prompts reach the app as requests that plugins cannot
  hear, so they make no sound while Hermes' own sounds are muted.
- Disable the plugin before deleting its file while Hermes is closed. Otherwise
  turn *Mute interface sounds* off by hand in Settings → Notifications.
- `window.hermesDesktop.readFileDataUrl` is used only for the fixed Windows
  media path and the file the user just chose in the native dialog. The SDK's
  `ctx.files` door can only read a folder the user granted through a picker,
  and asking a casual user to find `C:\Windows\Media` in a folder dialog was
  the wrong experience. Everything else stays on the SDK surface.
- No network calls, no agent tools, no Python half.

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
