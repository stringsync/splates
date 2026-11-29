/** A share as a whole percentage: `0.853` is `85%`. */
export function percent(share: number): string {
	return `${Math.round(share * 100)}%`;
}

/** A span in ms as minutes and seconds: `4m 10s`. */
export function duration(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) {
		return `${seconds}s`;
	}
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

export function mean(values: number[]): number {
	return values.length === 0
		? 0
		: values.reduce((sum, each) => sum + each, 0) / values.length;
}

export function quantile(values: number[], share: number): number {
	if (values.length === 0) {
		return 0;
	}
	const sorted = [...values].sort((first, second) => first - second);
	return (
		sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0
	);
}
