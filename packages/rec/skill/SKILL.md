---
name: rec
description: Investigate selected moments in a rec session (a narrated bug recording), by folder or by a `#rec:<name>` reference, and drive rec's Chrome with Playwright over CDP to reproduce or investigate. Use when given a rec session folder or a `#rec:<name>` reference, asked to act on a recording, or asked to look at or work in the page rec has open.
---

# rec

Use the rec executable available in the project. Commands below call it `rec`.
In the StringSync monorepo, use the root's `bin/rec` launcher.

## Investigate a session

**Never read an entire rec session**, even in chunks. Never watch the full
video or load a complete timeline, transcript, or log into context. Read only
the evidence needed to answer the request and stop once you have it.

Resolve a `#rec:<name>` with `rec sessions path <name>`. If it is on another
device, report that and continue without offering a new recording.

Extract only the processing status from the manifest before relying on the
reports. For a pending session, check `rec status --json` and wait while it
lists the session. If processing stopped, use `rec transcribe <dir> --reuse`
when a transcript exists. Without one, get approval before retrying paid
transcription. For a failed session, report its recorded reason and retry
command.

If you have a timestamp or moment number, go straight to its slice. Otherwise
preview the top findings with `head -n 30 moments.md` in the session folder.
For context, search the timeline or transcript for a relevant timestamp or
phrase with limited matches and surrounding lines. Open only the linked log
ranges needed. A typed remark comes from the person and a plain remark from
the agent. For a failed command log, the manifest gives the source-specific
retry.

Before acting on or citing a moment, run `rec slice <name> --moment <n>`
(or `--at <video time>`). Open the exact-time still ending in `-at.jpg`, then
the neighbouring stills. Pass the slice paths along with the finding. Use
these slices in place of watching the full recording. Linked structural
snapshots provide DOM and layout evidence. Check the capture time against the
event, follow iframe document indexes locally, and use the still for canvas pixels.

## Turn a findings handoff into work

For a request to act on a recording, open an analysis-only splates task named
for the session's subject once known. Offer one candidate per distinct finding
in the selected moments with a concrete completion condition. A
misunderstanding may warrant a clarity task. Ask which candidates to keep in
one multi-select question, marking the recommended choices and explaining that
the selection becomes one lane.

After the answer, create the lane with only those tasks in dependency order.
Cite video time and slice paths in each Before. Leave the tasks unstarted,
remove the analysis task from the main tree with `--reason done`, and finish
with the lane's queue card.

## Record a reproduction

Get approval with a run-command permission card naming the exact launch
command, even on an idle machine. If denied, continue without offering rec
again. Launch in the background from the directory whose environment values
should be scrubbed and whose Docker project should be followed. Set the
working URL. For agent narration use `--no-mic`. Otherwise audio records even
without an OpenAI key, though speech transcription needs one.

Wait for `staged:` and confirm the working tab with `rec sources`. Only the
person presses Start and Stop in the side panel. For a human reproduction,
give the precise steps and failure to watch for, then leave the tab to them.
They can highlight with Option-drag and narrate relevant typed input, since
rec omits field values. During recording, use `rec mark "<observation>"` for
agent narration, one mark per step. Stop saves the session before reports are
ready. Ctrl-C lets processing finish before exiting. A second interrupt exits
immediately.

## Attach to the working tab

Check `rec sources` first because Chrome can leave a stale port file. If it is
closed, ask the person to start rec. Attach Playwright's `chromium.connectOverCDP`
to the loopback port on line one of `~/.rec/chrome/DevToolsActivePort`. In the
existing context select the working page by URL, excluding rec's control and
extension pages. Keep the person's viewport, tabs and context intact. Use
`browser.close()` to disconnect. Ask before running `rec bench`, which opens
Chrome windows and occupies cores for its run.
