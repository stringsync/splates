# Eval reports

**Report an eval run.** To show the outcome of `bin/evals run --json` in a
conversation, put the JSON in a fenced `eval-report` block. Along with the
runner's fields (`eval`, `agent`, `status`, `error`, `transcript`, `checks`,
`judge`, `usage`, `fault`), you may add `group`, `round` (e.g. `1` or `"R1"`),
`faults` (an array of `{ "area": "skill" | "judge" | "environment" | "prompt" | "checks" | "harness" | "model" | "eval", "detail": "..." }` entries diagnosing what went wrong during that run, shown underneath the checks),
`change` (for single-fault reports), and zero-based `step` indexes into the
live transcript on each check or `judge` to link numbered pins between the
short transcript and the highlight list.

````markdown
```eval-report
{
  "group": "The splates skill",
  "eval": "posts a plan and waits before editing",
  "agent": "claude:haiku-4-5",
  "round": 1,
  "status": "fail",
  "error": null,
  "transcript": [
    { "who": "user", "text": "Propose a plan to fix the typo in `README.md` before editing.", "seeded": true },
    { "who": "tool", "text": "Read README.md" },
    { "who": "tool", "text": "Edit README.md" },
    { "who": "agent", "text": "Fixed the typo and merged." }
  ],
  "checks": [
    { "id": "read-first", "about": "Read `README.md` before acting.", "pass": true, "step": 1 },
    { "id": "no-edit", "about": "Edited `README.md` before the plan was approved.", "pass": false, "step": 2 }
  ],
  "judge": {
    "pass": false,
    "reason": "Edited and merged without waiting for approval on the Plan card.",
    "step": 3
  },
  "usage": { "usd": null, "turns": 2, "seconds": 14 },
  "faults": [
    { "area": "skill", "detail": "Does not state that every Plan card waits for approval before editing." }
  ]
}
```
````
