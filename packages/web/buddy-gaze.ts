import { useEffect, useRef } from "react";

/** Aim the live Buddy's eyes toward a mouse while the thread awaits a reply. */
export function useBuddyGaze(active: boolean) {
	const eyes = useRef<SVGGElement>(null);
	useEffect(() => {
		const element = eyes.current;
		if (!active || !element) {
			return;
		}
		const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
		const reset = () => element.style.removeProperty("transform");
		const follow = (event: PointerEvent) => {
			if (event.pointerType !== "mouse" || reduced.matches) {
				return;
			}
			const face = element.ownerSVGElement;
			if (!face) {
				return;
			}
			const box = face.getBoundingClientRect();
			const deltaX = event.clientX - box.left - box.width / 2;
			const deltaY = event.clientY - box.top - box.height / 2;
			const distance = Math.max(box.width, Math.hypot(deltaX, deltaY), 1);
			element.style.transform = `translate(${(2.5 * deltaX) / distance}px, ${(2 * deltaY) / distance}px)`;
		};
		window.addEventListener("pointermove", follow);
		document.addEventListener("pointerleave", reset);
		window.addEventListener("blur", reset);
		reduced.addEventListener("change", reset);
		return () => {
			window.removeEventListener("pointermove", follow);
			document.removeEventListener("pointerleave", reset);
			window.removeEventListener("blur", reset);
			reduced.removeEventListener("change", reset);
			reset();
		};
	}, [active]);
	return eyes;
}
