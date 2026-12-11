import { afterEach, describe, expect, it } from "bun:test";
import { FakeDictationLink, FakeMicrophone } from "core/dictate/testing";
import { Profiler } from "react";
import { Dictation } from "./dictation";
import { DictationContext } from "./dictation-context";
import { DictationStatus } from "./dictation-status";
import { act, cleanup, render, waitFor } from "./testing-library";

afterEach(cleanup);

describe("DictationStatus", () => {
	it("updates the waveform and level dot without re-rendering on every audio tick", async () => {
		const microphone = new FakeMicrophone();
		const link = new FakeDictationLink();
		const dictation = new Dictation(microphone, async () => link);
		let renders = 0;

		try {
			const view = render(
				<DictationContext value={dictation}>
					<Profiler
						id="dictation-status"
						onRender={() => {
							renders += 1;
						}}
					>
						<DictationStatus expanded />
					</Profiler>
				</DictationContext>,
			);

			act(() => {
				dictation.listen();
			});
			await waitFor(() =>
				expect(
					view.container.querySelector("[data-phase='recording']"),
				).not.toBeNull(),
			);

			const before = renders;
			act(() => {
				microphone.tick(0.2);
				microphone.tick(0.6);
				microphone.tick(0.9);
				microphone.tick(0.4);
				microphone.tick(0.8);
			});

			// Audio ticks happen at 10 Hz; driving the strip and dot outside React avoids per-tick re-renders.
			expect(renders).toBe(before);
			const waveform = view.container.querySelector(".dictation-waveform");
			expect(waveform?.tagName.toLowerCase()).toBe("canvas");

			const dot = view.container.querySelector<HTMLElement>(".dictation-level");
			expect(dot).not.toBeNull();
			const expectedRoot = Math.sqrt(0.8);
			expect(Number(dot?.style.opacity)).toBeCloseTo(
				0.2 + expectedRoot * 0.8,
				3,
			);
			expect(dot?.style.transform).toBe(`scale(${0.4 + expectedRoot * 0.6})`);
		} finally {
			dictation.dispose();
		}
	});
});
