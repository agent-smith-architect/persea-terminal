# Dictation

The microphone appears in a Control terminal's Composer, including workspace
panes and Quick Shell, and in the footer of an editable note. An operator must
first [configure speech to text](../deploy/README.md). The browser reads the
document capability at startup. Missing or invalid metadata leaves the controls
out of the page. Only the operator's first activation requests microphone access.
A remote service requires confirmation before capture. The choice lasts for the
browser tab's session, or just this recording if session storage is unavailable.

Every transcription POST includes `X-Persea-Speech-Policy: local` or
`X-Persea-Speech-Policy: remote`, including a CSRF retry. A 409
`speech_policy_changed` response or a disabled route (HTTP 404 or 405)
cancels capture, drops all queued audio and clears remote consent. The draft stays intact. The browser refreshes
`GET /api/capabilities` with `cache: "no-store"` for all editors in the
document. Activate Mic again and confirm if the service is now remote.
A missing or failed capability refresh disables dictation until a successful
refresh or reload. Prior audio is never resubmitted under the new policy.
Local Undo remains available for an unchanged draft even when Mic is disabled.

## Editor controls

Composer and Notes swap their normal actions for a single Dictation toolbar
in the same pinned footer. The terminal keybar stays independent. The row
uses 44 px on touch screens and 40 px on fine pointers in Composer. Notes
keeps 44 px inside its 51 px footer and continues updating the path and save
status behind the recording controls. Its Mic sits under Stop. The path
shortens first to make space for the save status and Undo. Composer places
Undo before Fix, Restore and Clear. When the current commands and labels
would crowd Insert, **More composer actions** holds secondary commands.
During recording, a single Live toggle replaces the mode pair below 320 px.
Cancel uses a × icon below 240 px. Below
200 px the timer remains available to assistive technology. With the full
layout the timer sits to the right of Stop. Recording and review actions
stay clear of Insert, including the wider **Insert anyway** confirmation.
Starting dictation disarms that confirmation. For 350 ms after the footer
changes actions or Undo disappears, a second pointer tap cannot activate
a replacement command. This includes **Stop** revealing **Add to draft**,
**Add to note** or retry controls. **Single** and **Live** respond immediately,
even just after **Mic**. Keyboard actions still work.

Use Left or Right to move through the toolbar, Home or End to jump to either
end, and Tab to leave it. Pointer actions preserve editor focus. Activating
Mic in another pane designates it and moves focus to a toolbar button,
keeping keys away from the old pane without focusing the new textarea.
The polite status announces completion. During Live recording a pulsing
dot indicates processing without announcing each upload. It stays still
when reduced motion is requested.
Disclosure, stopped review and failure details appear below the editor. The local
editor body scrolls to reveal them on entry and when its size changes.
When Composer has less than 40 px for the body, a scrollable panel above
the footer keeps the explanation and actions visible. Tab into a floating
or overflowing **Dictation details** region to scroll with Page Down or arrows.
On desktop a standalone Composer fits beside either side of a resizable drawer;
in a workspace split, dictation cancels if a drawer covers the pane with too
little room for controls.

Passive notices float above Composer or inside the Notes editor without
moving the text or controls. **Review pending** stays visible until you
press **Stop** to review the transcript. A session with no recognized text
shows **No speech detected** for four seconds after the queue finishes.
An empty phrase during Live capture stays quiet. Any recognized phrase,
even one discarded in review, suppresses the empty notice for that session.
Canceling, discarding a failed phrase or stopping on the silence timeout also
suppresses it. The silence timeout and Live fallback notices last eight seconds.
Other warnings stay until dismissed with **×**, editing, undoing, sending,
starting a new recording or leaving the editor. The polite status announces each notice
without another announcement when its timer expires.

Composer holds its height across dictated edits until a manual edit, grip
resize or viewport change. Each append follows the new text inside the
editor if the selection ended at the end of the draft and the view was
within 24 px of the bottom. Scrolling up keeps the reading position.

## Editing

1. Place the caret or select text. Tap **Mic**. **Single** is the initial mode.
2. Speak, then tap **Stop**. For several phrases, choose
   **Live** while recording. Each natural pause submits a complete clip. You can
   switch back to Single during capture. A **LIVE** badge on Mic shows when
   the editor remembers Live mode. Keyboard activation moves focus to
   **Continue**, **Cancel** or **Stop** as each becomes available.
3. Check the draft. Typing, pasting, composing or moving the selection during
   transcription pauses automatic placement. Choose **Add to draft** or **Add to note**
   to use the current selection, or **Discard** to skip one result. An empty result
   leaves the selection intact. A reconciled or rejected Notes image counts
   as an edit. Single matching sentence endings at either boundary are reused,
   with the caret placed after a reused ending for the next phrase. A lone
   punctuation transcript preserves the mark when replacing selected text, and
   a Markdown image opener (`![`) always stays intact. Continued phrases
   stay inside paired Markdown emphasis, strikethrough and inline code on
   the same line. A punctuation-only result that changes no text preserves
   the previous **Undo dictation**.
4. **Stop** lets the queue finish. **Cancel** aborts the current operation.
   Escape cancels disclosure, microphone access, capture and transcription.
   A finished review or failure requires an explicit choice. With multiple
   phrases waiting, **Cancel all** drops the entire queue without uploading
   the next phrase. In Composer panes under 176 px wide, **Discard** moves
   into the review details to keep the delivery target clear. Accepted text remains.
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
draft of more than about 128K characters (256 KiB as the browser stores it) or a
note over the 256 KiB local backup budget needs **Add anyway** after a warning.
The warning scrolls into view and the 350 ms tap guard starts again. Trim the
draft first to keep offline recovery. A terminal paste over 256 KiB including staged
paths and framing, or a note over 1 MiB of UTF-8, requires trimming before the
transcript can be inserted.

## Capture and recovery

The level meter updates about 12 times a second. With reduced motion it
shows three levels, empty for silence or unavailable input, half for quiet
audio and full at −35 dBFS or louder. The timer shows total elapsed time
and highlights the final 30 seconds. The browser records mono where
available, preferring WebM/Opus then Ogg/Opus at 32 kbps, then MP4/AAC at
64 kbps. It retries recorder construction without the bitrate hint when needed.

While recording, the browser requests a screen wake lock where supported.
Recording still works if the request is denied. Capture releases the lock
as soon as it ends, even if a transcription is pending. Hiding the page
cancels active dictation, including uploads and review, and leaves the warning
**Dictation canceled because the page was hidden.** An idle tab keeps Undo and
the selected mode. Returning to Notes preserves the warning and any Undo
unless the note changes on disk. Leaving the page (`pagehide`) resets both.

Live mode starts recording before classifying audio. It samples energy every
40 ms, estimates background noise and uses separate speech and silence
thresholds. A sustained, nearly flat background hum raises the noise estimate.
After confirmed speech, about 800 ms of silence closes a phrase. **Stop** also
keeps short bursts below the usual 120 ms confirmation time. After a phrase
has been submitted, Stop skips an unconfirmed tail shorter than 400 ms
to avoid uploading a click. A first utterance or a longer tail retains
even a brief burst of energy.
After 30 seconds it prefers a shorter pause and at 45 seconds it forces a cut.
Thirty seconds without speech ends the session. These windows start when you
select Live and restart with each new clip. Switching from Single keeps the
audio already recorded. Total capture across both modes is capped at the
smaller of the advertised duration and five minutes. Restarting a recorder
during a forced cut can lose audio at the boundary.

The browser requests Web Audio resume during activation and retries after
microphone access if the context is still suspended. On a running, unmuted
input, repeated audio-clock readings are skipped. After 160 ms without
progress, pause detection is suspended. A suspended context, a muted track
or a measurement error suspends detection immediately. Recording and byte
limits continue. On the first fresh sample the detector restarts the
pause timer, keeping earlier speech, short bursts of energy and the original
45-second clip deadline. It counts new speech immediately and waits for
240 ms of stable measurements before acting on pauses.

After three seconds without usable clock progress, capture continues in
Single. Only active Live users or those who try **Live** see a fallback
notice. The Live button retains the reason and pressing it can resume a
suspended audio context. After 240 ms of stable progress, Live returns
automatically if selected, with the original clip deadline. Stopping or
canceling during fallback also remembers Live for the next recording.
Choosing Single cancels that return.

Noise suppression can produce exact zeros throughout a pause. These samples
count as silence while the clock advances and never disable Live. If the
entire clip has been digital silence, **Stop** still submits it for checking,
subject to the brief tail rule. The first nonzero sample ends that precaution.
Missing measurements independently protect a possibly audible recording.
A persistently muted or ended track stops capture. A usable partial recording
is transcribed for explicit review. Cancellation or loss of ownership always
discards uncommitted audio.

Each phrase uses a separate MediaRecorder on the same stream. A slot is
reserved before finalization, so even out-of-order stop events preserve
recording order. One upload runs at a time with at most two waiting clips.
The third occupied slot stops capture visibly and drains the queue. The
recorder enforces the advertised byte limit per clip, bounding retained audio
to three times that limit. Oversize or interrupted recordings surface an error.

Audio goes only to the same-origin `POST /api/transcriptions` as a raw completed
container, with the CSRF token and a 290-second request deadline. This covers the front
door's 75-second upload budget, 200-second transcription budget and
280-second response deadline. A 403 triggers one CSRF refresh and
resubmission. Permanent failures such as oversized audio discard the unusable
clip immediately. Choose **Redo** to record again or **Dismiss** to finish.
If more phrases are queued, Redo records one replacement in Single mode
while later clips wait. An empty replacement leaves the failure unresolved
with **Redo** and **Discard** available. **Discard** skips the failed phrase. Subsequent
phrases require explicit review in either case.

Temporary failures, including HTTP 400 `audio_upload_incomplete`, keep the
clip in memory for an explicit **Retry**. A malformed `invalid_audio_request`
discards the clip. The countdown shows both the wait and the time left before deletion. Retention
lasts 60 seconds or until 30 seconds after Retry-After ends, whichever is
longer. A 60-second wait on HTTP 429 or 503 gives 90 seconds of retention.
Retrying an ambiguous remote failure may incur another charge. The browser
never persists audio or includes terminal context in an upload.

For each admitted request the front door logs the outcome, HTTP status,
canonical media type, byte count, upload and provider times, upstream status
and remote flag. It omits audio, transcript, prompt, credentials and provider
response bodies. A zero status indicates no response for that stage.

## Ownership and verification

`DictationBar` adapts each textarea to `DictationController`. A document-wide
`DictationCoordinator` cancels the previous operation before granting another.

Composer requires Control to start a recording. During a brief disconnect
or a same-session reattach (width refit, generation rotation or recovery,
or subscriber lag), recording, queued uploads, review, Retry, Undo and the
Live preference survive. This includes an automatic attempt to reclaim the
page's own stale lease. Stop and Cancel stay accessible. Retry keeps its
original expiry. Reconnecting leaves keyboard focus with Composer and pauses
automatic placement for the rest of the recording, even before the next
connection opens. Choose **Add to draft** or **Discard** for each result.

When recovery reaches `OFFLINE`, the **Connection lost** card replaces the
controls. Dictation resets immediately even though connection probes continue.
The same reset applies on a switch to Observe, takeover by another attachment,
a lease refusal without automatic reclaim, failed reclaim, terminal refusal,
exhausted retries, session switch or read-only editor. This stops capture,
releases the wake lock and clears unplaced phrases, Retry audio, Undo and
the Live preference.

Closing, hiding, switching or retiring the owning editor invalidates the
operation, releases tracks and closes the audio context. This includes
pane reassignment, a workspace switch that retains the same session,
the dashboard overlay and full-screen drawers. Opening a side-by-side desktop
drawer leaves the underlying editor available for dictation. Permission grants
and replies that arrive later cannot edit the next draft. A note's first
autosave can assign a permanent filename without changing the editing owner.

Run `npm run test:dictation` and `npm run test:dictation-browser` in `ui/`.
The browser gate uses TLS, mocked media and a fixture endpoint in Chromium,
Firefox and WebKit. It samples editor position and height on every frame
through recording, transcription and Undo, allowing at most 1 CSS px of
movement. It checks focus, controls, terminal input and resize counters,
cleanup, CSP and the console. It also checks consecutive multiline edits
and Undo for zero movement, checks notice appearance and dismissal in both
editors, hit-tests Stop and Cancel beside wide drawers, exercises 95 ms double taps at real button
coordinates and verifies that switching panes routes physical keys correctly. Direct invocation with
`node test/run_dictation_browser.cjs` defaults to Chromium. Set
`PERSEA_DICTATION_ENGINE` to select an engine.

Run `npm run test:dictation-browser -- --codecs` with a working audio backend
to exercise native encoders. This optional lane uses a synthetic Web Audio
stream, checks the container signature and independently decodes two Live
clips in each supported browser. Engines without a compatible recorder report
a skip. Microphone permissions, noise thresholds, provider decoding and
iOS keyboard, AAC and interruption behavior still need device verification.
