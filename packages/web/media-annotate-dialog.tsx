import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { type JSX, type RefObject, useRef } from "react";
import { LIGHTBOX_BACKDROP_CLASS } from "./lightbox-shell";
import { MediaAnnotateBoard } from "./media-annotate-board";
import type { MediaAnnotation, PendingMediaNote } from "./media-annotation";

/**
 * Full-screen dialog wrapping `MediaAnnotateBoard` for annotating video frames,
 * timeline ranges, and audio stems.
 */
export function MediaAnnotate({
	annotation,
	onCommit,
	onCancel,
	finalFocus,
}: {
	/** Active media annotation session, or `null` when closed. */
	annotation: MediaAnnotation | null;
	onCommit: (notes: PendingMediaNote[]) => void;
	onCancel: () => void;
	finalFocus?: RefObject<HTMLElement | null> | undefined;
}): JSX.Element {
	const last = useRef(annotation);
	if (annotation !== null) {
		last.current = annotation;
	}
	return (
		<DialogPrimitive.Root
			open={annotation !== null}
			onOpenChange={(open) => {
				if (open || annotation === null) {
					return;
				}
				onCancel();
			}}
		>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Backdrop
					forceRender
					className={LIGHTBOX_BACKDROP_CLASS}
				/>
				{last.current !== null && (
					<MediaAnnotateBoard
						annotation={last.current}
						onCommit={onCommit}
						onCancel={onCancel}
						finalFocus={finalFocus}
					/>
				)}
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}
