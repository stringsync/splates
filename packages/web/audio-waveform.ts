/**
 * Generates deterministic, realistic-looking normalized waveform bars in `[0.2..1]`
 * for a stem while real audio is decoding (or when AudioContext decoding is
 * unavailable, such as cross-origin streams or test environments).
 */
export function fallbackWaveformPeaks(seed: string, bars = 96): number[] {
	let hash = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		hash ^= seed.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	const out: number[] = [];
	for (let i = 0; i < bars; i++) {
		hash ^= hash << 13;
		hash ^= hash >>> 17;
		hash ^= hash << 5;
		const rand = ((hash >>> 0) % 1000) / 1000;
		// Gentle envelope so bars look cohesive like the approved audio mock.
		const wave = 0.55 + 0.25 * Math.sin(i * 0.22 + (seed.length % 7));
		out.push(Math.min(1, Math.max(0.25, wave * 0.7 + rand * 0.35)));
	}
	return out;
}

/**
 * Fetches and decodes an audio URL with Web Audio to extract normalized peak
 * bars. Returns `null` if decoding fails or AudioContext is unsupported.
 */
export async function decodeWaveformPeaks(
	url: string,
	bars = 96,
	signal?: AbortSignal,
): Promise<{ peaks: number[]; duration: number } | null> {
	if (
		typeof AudioContext === "undefined" &&
		typeof webkitAudioContext === "undefined"
	) {
		return null;
	}
	try {
		const response = await fetch(url, { signal });
		if (!response.ok) {
			return null;
		}
		const buffer = await response.arrayBuffer();
		const Ctx =
			typeof AudioContext !== "undefined" ? AudioContext : webkitAudioContext;
		const ctx = new Ctx();
		try {
			const decoded = await ctx.decodeAudioData(buffer);
			const channel = decoded.getChannelData(0);
			const step = Math.max(1, Math.floor(channel.length / bars));
			const raw: number[] = [];
			let max = 0;
			for (let i = 0; i < bars; i++) {
				const start = i * step;
				const end = Math.min(channel.length, start + step);
				let peak = 0;
				for (let j = start; j < end; j++) {
					const sample = Math.abs(channel[j] ?? 0);
					if (sample > peak) {
						peak = sample;
					}
				}
				raw.push(peak);
				if (peak > max) {
					max = peak;
				}
			}
			const peaks = raw.map((value) =>
				max > 0 ? Math.max(0.18, Math.min(1, value / max)) : 0.25,
			);
			return { peaks, duration: decoded.duration };
		} finally {
			void ctx.close().catch(() => {});
		}
	} catch {
		return null;
	}
}

declare const webkitAudioContext: typeof AudioContext;
