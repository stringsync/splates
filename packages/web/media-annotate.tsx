import { type JSX, type RefObject, useRef, useState } from "react";
import { MediaAnnotate } from "./lazy-pages";
import {
	MediaAnnotation,
	type MediaMark,
	type MediaTarget,
	type PendingMediaNote,
} from "./media-annotation";

/**
 * Hook that opens the video/audio annotator for a `MediaTarget` (optionally
 * seeded with existing marks to re-edit) and resolves with the committed
 * `PendingMediaNote[]` (or `null` if cancelled).
 */
export function useMediaAnnotate(finalFocus?: RefObject<HTMLElement | null>): {
	open: (
		target: MediaTarget,
		initialMarks?: readonly MediaMark[],
	) => Promise<PendingMediaNote[] | null>;
	annotate: JSX.Element;
} {
	const [annotation, setAnnotation] = useState<MediaAnnotation | null>(null);
	const shown = useRef(false);
	const finish = useRef<(notes: PendingMediaNote[] | null) => void>(() => {});

	const open = (
		target: MediaTarget,
		initialMarks?: readonly MediaMark[],
	): Promise<PendingMediaNote[] | null> => {
		const opened = new MediaAnnotation(
			target,
			initialMarks ? [...initialMarks] : [],
		);
		if (opened.marks.length > 0) {
			opened.select(0);
		}
		shown.current = true;
		setAnnotation(opened);
		return new Promise<PendingMediaNote[] | null>((resolve) => {
			finish.current = resolve;
		});
	};

	const commit = (notes: PendingMediaNote[]) => {
		setAnnotation(null);
		finish.current(notes);
	};

	const cancel = () => {
		setAnnotation(null);
		finish.current(null);
	};

	return {
		open,
		annotate: (
			<>
				{shown.current && (
					<MediaAnnotate
						annotation={annotation}
						onCommit={commit}
						onCancel={cancel}
						finalFocus={finalFocus}
					/>
				)}
			</>
		),
	};
}
