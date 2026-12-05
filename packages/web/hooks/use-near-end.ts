import { useEffect, useState } from "react";

/**
 * Watches the element at the end of a paged list: `ref` goes on it, and
 * `near` turns true when it comes within 200px of sight while `pending`, for
 * the next page to draw itself. Turning `pending` off while a page loads and
 * back on after watches again, so `near` turns true at once if the end is
 * still in sight and a tall window fills.
 */
export function useNearEnd(pending: boolean): {
	ref: (element: HTMLElement | null) => void;
	near: boolean;
} {
	const [end, setEnd] = useState<HTMLElement | null>(null);
	const [near, setNear] = useState(false);
	useEffect(() => {
		if (
			end === null ||
			!pending ||
			typeof IntersectionObserver === "undefined"
		) {
			setNear(false);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => setNear(entries.some((each) => each.isIntersecting)),
			{ rootMargin: "200px" },
		);
		observer.observe(end);
		return () => observer.disconnect();
	}, [end, pending]);
	return { ref: setEnd, near };
}
