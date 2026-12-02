# core/jev

TypeSafe's Jev (System One) client. Sends a state and one or more typed
questions (`noul`, `choice`, or `score`) to `/v1/systemone`, retries transient
429 and 5xx responses with `Retry-After` support, jittered exponential backoff,
and a maximum wait cap, and honors `AbortSignal`.

```ts
import { JevClient } from "core/jev";

const jev = new JevClient(apiKey, { model: "jev-latest" });
const reply = await jev.ask({
	state: { path: "a.ts", file: "export const x = 1;" },
	questions: {
		ok: { type: "noul", instructions: "Is `file` valid?" },
	},
});
```

Bare numeric answers in a reply are normalized to `{ type: "noul", noul }`, and
`reply.inputTokens` and `reply.model` report usage and the resolved model
version when the server returns them.

In a test, `FakeJev` from `core/jev/testing` records each request in
`jev.requests` and answers from a fixed reply, an error, or a callback.
