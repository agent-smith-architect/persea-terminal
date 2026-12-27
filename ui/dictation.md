# Dictation

The microphone appears in a Control terminal's Composer, including workspace
panes and Quick Shell, and in the footer of an editable note. An operator must
first [configure speech to text](../deploy/README.md). The browser reads the
document capability at startup. Missing or invalid metadata leaves the controls
out of the page. Only the operator's first activation requests microphone access.
A remote service requires confirmation before capture. The choice lasts for the
browser tab's session, or just this recording if session storage is unavailable.

## Editing

1. Place the caret or select text. Tap **Mic**. **Single** is the initial mode.
2. Speak, then tap **Stop** or the microphone again. For several phrases, choose
   **Live** while recording. Each natural pause submits a complete clip. You can
   switch back to Single during capture. The idle Mic label tells you which
   mode the next recording will use. Keyboard activation moves focus to
   **Continue**, **Cancel** or **Stop** as each becomes available.
3. Check the draft. Typing, pasting, composing or moving the selection during
   transcription pauses automatic placement. Choose **Insert here** at the
   current selection or **Discard** for each pending result. An empty result
   leaves the selection intact.
4. **Cancel** or Escape stops the mic, aborts requests and drops uncommitted
   phrases. **Stop** lets the queue finish. Either way, accepted text remains.
   Native Undo is available when the browser accepts an insertText edit.
   **Undo dictation** restores the latest edit while the draft is unchanged
   and the before/after pair fits the in-memory limit of 1,048,576 UTF-16 units.

Dictation never sends terminal input. Insert, Insert as one line and keyboard
submission stay blocked until the recording, queue and review are resolved.
Only a later explicit Insert can deliver a Composer draft. Existing attachments
participate in the atomic paste size check. Notes use their normal local draft
backup and debounced server autosave, so accepted text can reach the Notes
server before the microphone stops.

Placement checks the size of the prospective draft before editing. A Composer
draft over 128 KiB after JSON serialization or a note over the 256 KiB local
backup budget needs an explicit **Insert here** after a warning. Trim the draft
first to keep offline recovery. A terminal paste over 256 KiB including staged
paths and framing, or a note over 1 MiB of UTF-8, requires trimming before the
transcript can be inserted.

## Capture and recovery

The level meter updates about 12 times a second and stays static with reduced
motion. The timer shows total elapsed time. The browser records mono where
available, preferring WebM/Opus then Ogg/Opus at 32 kbps, then MP4/AAC at
64 kbps. It retries recorder construction without the bitrate hint when needed.

Live mode starts recording before classifying audio. It samples energy every
40 ms, estimates background noise and uses separate speech and silence
thresholds. A sustained, nearly flat background hum raises the noise estimate.
After confirmed speech, about 800 ms of silence closes a phrase. **Stop** also
keeps short bursts below the usual 120 ms confirmation time, so a quick final
word is included. Silence alone is discarded in Live mode.
After 30 seconds it prefers a shorter pause and at 45 seconds it forces a cut.
Thirty seconds without speech ends the session. Capture is capped at the
smaller of the advertised duration and five minutes. Restarting a recorder
during a forced cut can lose audio at the boundary.

Each phrase uses a separate MediaRecorder on the same stream. A slot is
reserved before finalization, so even out-of-order stop events preserve
recording order. One upload runs at a time with at most two waiting clips.
The third occupied slot stops capture visibly and drains the queue. The
recorder enforces the advertised byte limit per clip, bounding retained audio
to three times that limit. Oversize or interrupted recordings surface an error.

Audio goes only to the same-origin `POST /api/transcriptions` as a raw completed
container, with the CSRF token and a 245-second request deadline. The front
door handles the provider connection. A 403 triggers one CSRF refresh and
resubmission. Permanent failures such as oversized audio discard the unusable
clip immediately. Choose **Record again** or **Dismiss**. If more phrases are
queued, dismissing the failed phrase continues the queue in order.

Temporary failures keep the clip in memory for an explicit **Retry**. The
countdown shows both the wait and the time left before deletion. Retention
lasts 60 seconds or until 30 seconds after Retry-After ends, whichever is
longer. A 60-second wait on HTTP 429 or 503 gives 90 seconds of retention.
Retrying an ambiguous remote failure may incur another charge. The browser
never persists audio or includes terminal context in an upload.

## Ownership and verification

`DictationBar` adapts each textarea to `DictationController`. A document-wide
`DictationCoordinator` cancels the previous operation before granting another.
Closing, hiding, switching or retiring the owning editor invalidates the
operation, releases tracks and closes the audio context. This includes loss of
Control, pane reassignment, a workspace switch that retains the same session,
the dashboard overlay and full-screen drawers. Opening a side-by-side desktop
drawer leaves the underlying editor available for dictation. Permission grants
and replies that arrive later cannot edit the next draft. A note's first
autosave can assign a permanent filename without changing the editing owner.

Run `npm run test:dictation` and `npm run test:dictation-browser` in `ui/`.
The browser gate uses TLS, mocked media and a fixture endpoint in Chromium,
Firefox and WebKit. It checks editor behavior, terminal input counters,
cleanup, CSP and the console. Direct invocation with
`node test/run_dictation_browser.cjs` defaults to Chromium. Set
`PERSEA_DICTATION_ENGINE` to select an engine.

Run `npm run test:dictation-browser -- --codecs` with a working audio backend
to exercise native encoders. This optional lane uses a synthetic Web Audio
stream, checks the container signature and independently decodes two Live
clips in each supported browser. Engines without a compatible recorder report
a skip. Microphone permissions, noise thresholds, provider decoding and
iOS keyboard, AAC and interruption behavior still need device verification.
