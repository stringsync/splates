# Staging checks

A staging check is a one-off board task that verifies a merged change on a
deployed stage (usually staging) before the ship goes on to the next one
(usually prod). The queue never starts it: the next ship that releases its
target and carries the change starts it, waits for it, and stops unless it
passes.

Dev comes first. Prove a change with a test or a dev run whenever one can
show it, and leave a staging check only for the rest.

## When to leave one

Leave one when the user asks ("check this in staging"), or when the behavior
depends on something no test or dev run reproduces:

- real cloud services (object storage and its CORS or lifecycle rules,
  queues, mail, a CDN, IAM permissions);
- infrastructure or deploy configuration (stack changes, secrets, environment
  values, images);
- data or volumes only the deployed stage has.

Never leave one for behavior a test, rig or local run already proves, to
repeat the ship's own smoke test, or as a general "make sure nothing broke".
A task with a Plan card names the check in its Details, so the user can drop
or add one there. A project's `AGENTS.md` names its staging target; a project
with no ship target that another follows has no staging checks.

## Writing one

Add it from the task's worktree before merging, so it checks that task's
merge (from the main tree it checks what is merged now):

```sh
splates task add "Upload URLs cannot overwrite a recording on staging" --slug check-upload-urls --staging-check app-staging 'A finished upload cannot be overwritten through its upload URL on staging.

- [ ] Sign in, start an upload of a small MP3 and finish it.
- [ ] PUT different bytes to the same upload URL again.
- Passing: the second PUT is refused, and the recording still plays the first file.
- Failing: the second PUT succeeds, or the recording changes.

Checks #6724. Delete the recording afterwards.'
```

Whoever runs it has none of your conversation and about ten minutes. Give the
exact steps, what passing and failing look like, the task it checks, and what
to clean up. One behavior per check; say so in the `Merged` card.

## Running one

A ship starts you on a check with its run id. The check is the whole task:

1. Do exactly what the task says against the deployed target. Change no
   code, start no ship, and follow the project's rules for reaching the
   stage.
2. Leave nothing behind: delete the data you made on the stage, and save no
   script or fixture in the repository.
3. **Passed:** `splates ships note <run> "<what you saw>"`, then
   `splates remove <task> --reason done` and a `## ✅ Done:` card.
4. **Failed:** `splates ships note <run> "<what you saw>"`, add a fix task
   saying what you saw and how to see it again, then
   `splates defer <task> --board --why "<what failed>" --detail "<findings>"`.
   That stops the ship at once; the check waits on the board and the next ship
   runs it again. Never defer because you ran short of time on a check that
   was passing: finish it.
5. After a failure, help the user choose what to do with the stage, which now
   runs the change: end on a questions card ([questions.md](questions.md))
   whose choices are rolling back, rolling forward with the fix, or another
   corrective step (a flag, a config value), each saying what it costs here.
   Check first whether a rollback is clean (a destructive migration, data
   already written in the new shape, how long it takes). Only the user starts
   a ship, a rollback included.

## Running them from a ship

A project runs its checks from a step of the target that ships after the one
checked, before anything irreversible:

```sh
splates ships checks app-staging --timeout 10m
```

It starts each check the release carries as that ship's own agent (they show
under "Agents on this ship"), exits 0 once every one passed or there are
none, and exits non-zero when one failed or the timeout passed. Retrying the
step follows checks still running and starts the others again; a code fix
needs a new ship, since the stage has to be deployed again.
