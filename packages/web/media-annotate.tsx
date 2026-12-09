import { type JSX, type RefObject, useRef, useState } from "react";
import { MediaAnnotate } from "./lazy-pages";
import {
	MediaAnnotation,
	type MediaTarget,
	type PendingMediaNote,
} from "./media-annotation";

/**
 * Hook that opens the video/audio annotator for a `MediaTarget` and resolves
 * with the committed `PendingMediaNote[]` (or `[]` if cancelled).
 */
export function useMediaAnnotate(finalFocus?: RefObject<HTMLElement | null>): {
	open: (target: MediaTarget) => Promise<PendingMediaNote[]>;
	annotate: JSX.Element;
} {
	const [annotation, setAnnotation] = useState<MediaAnnotation | null>(null);
	const shown = useRef(false);
	const finish = useRef<(notes: PendingMediaNote[]) => void>(() => {});

	const open = (target: MediaTarget): Promise<PendingMediaNote[]> => {
		const opened = new MediaAnnotation(target);
		shown.current = true;
		setAnnotation(opened);
		return new Promise<PendingMediaNote[]>((resolve) => {
			finish.current = resolve;
		});
	};

	const commit = (notes: PendingMediaNote[]) => {
		setAnnotation(null);
		finish.current(notes);
	};

	const cancel = () => {
		setAnnotation(null);
		finish.current([]);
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
