import {
	formatMediaTime,
	frameAnchor,
	type MediaMark,
} from "./media-annotation";

/** Vivid magenta ink matching the image annotator and approved media mocks. */
export const MEDIA_INK = "#ff1f8f";

/**
 * Draws spatial video marks (`box`, `arrow`, `pin`) and their numbered pink
 * badges onto a canvas of size `width x height`.
 */
export function drawVideoMarks(
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
	entries: readonly { mark: MediaMark; index: number }[],
	draft: MediaMark | null,
	selected: number | null,
): void {
	if (width <= 0 || height <= 0) {
		return;
	}
	const scale = Math.max(width, height);
	const stroke = Math.max(2.5, Math.round(scale / 220));
	const badgeRadius = Math.max(12, Math.round(stroke * 3.6));

	context.save();
	context.lineCap = "round";
	context.lineJoin = "round";

	for (const { mark, index } of entries) {
		drawShape(context, mark, width, height, stroke);
		drawBadge(
			context,
			mark,
			index + 1,
			width,
			height,
			badgeRadius,
			index === selected,
		);
	}

	if (draft !== null && draft.from !== undefined && draft.to !== undefined) {
		drawShape(context, draft, width, height, stroke);
	}

	context.restore();
}

function drawShape(
	context: CanvasRenderingContext2D,
	mark: MediaMark,
	width: number,
	height: number,
	stroke: number,
): void {
	if (mark.from === undefined || mark.to === undefined) {
		return;
	}
	const x1 = mark.from.x * width;
	const y1 = mark.from.y * height;
	const x2 = mark.to.x * width;
	const y2 = mark.to.y * height;

	const path = new Path2D();
	if (mark.shape === "box") {
		const left = Math.min(x1, x2);
		const top = Math.min(y1, y2);
		const boxWidth = Math.abs(x2 - x1);
		const boxHeight = Math.abs(y2 - y1);
		if (typeof path.roundRect === "function") {
			path.roundRect(
				left,
				top,
				boxWidth,
				boxHeight,
				Math.min(6, boxWidth / 4, boxHeight / 4),
			);
		} else {
			path.rect(left, top, boxWidth, boxHeight);
		}
	} else if (mark.shape === "arrow") {
		const angle = Math.atan2(y2 - y1, x2 - x1);
		const head = stroke * 4.5;
		path.moveTo(x1, y1);
		path.lineTo(x2, y2);
		for (const side of [-1, 1]) {
			path.moveTo(x2, y2);
			path.lineTo(
				x2 - head * Math.cos(angle + side * 0.5),
				y2 - head * Math.sin(angle + side * 0.5),
			);
		}
	} else if (mark.shape === "pin") {
		path.arc(x1, y1, stroke * 1.4, 0, Math.PI * 2);
	}

	context.shadowColor = "rgba(0, 0, 0, 0.45)";
	context.shadowBlur = stroke * 2;
	context.strokeStyle = MEDIA_INK;
	context.lineWidth = stroke;
	context.stroke(path);
	context.shadowColor = "transparent";
}

function drawBadge(
	context: CanvasRenderingContext2D,
	mark: MediaMark,
	label: number,
	width: number,
	height: number,
	radius: number,
	isSelected: boolean,
): void {
	const anchor = frameAnchor(mark);
	const cx = Math.min(
		width - radius - 2,
		Math.max(radius + 2, anchor.x * width),
	);
	const cy = Math.min(
		height - radius - 2,
		Math.max(radius + 2, anchor.y * height),
	);

	context.shadowColor = "rgba(0, 0, 0, 0.45)";
	context.shadowBlur = 6;
	context.fillStyle = isSelected ? MEDIA_INK : "#d81b7a";
	context.beginPath();
	context.arc(cx, cy, radius, 0, Math.PI * 2);
	context.fill();
	context.shadowColor = "transparent";

	context.fillStyle = "white";
	context.font = `700 ${Math.round(radius * 1.05)}px system-ui, -apple-system, sans-serif`;
	context.textAlign = "center";
	context.textBaseline = "middle";
	context.fillText(String(label), cx, cy + 0.5);
}

/**
 * Captures the current paused video frame with `mark` drawn on it as a PNG
 * `File` (for the agent) and a compact thumbnail data URL (for the composer
 * chip). Returns `null` when the video has no decoded pixels or canvas export
 * is unavailable (e.g. cross-origin taint or headless DOM).
 */
export async function captureVideoFrame(
	video: HTMLVideoElement | null,
	mark: MediaMark,
	markNumber: number,
): Promise<{ file: File; thumbnailUrl: string } | null> {
	if (video === null || video.videoWidth <= 0 || video.videoHeight <= 0) {
		return null;
	}
	const width = video.videoWidth;
	const height = video.videoHeight;
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d");
	if (context === null) {
		return null;
	}
	try {
		context.drawImage(video, 0, 0, width, height);
		if (mark.from !== undefined && mark.to !== undefined) {
			drawVideoMarks(
				context,
				width,
				height,
				[{ mark, index: markNumber - 1 }],
				null,
				markNumber - 1,
			);
		}
		const blob = await new Promise<Blob | null>((resolve) =>
			canvas.toBlob(resolve, "image/png"),
		);
		if (blob === null) {
			return null;
		}
		const stamp = formatMediaTime(mark.time).replace(":", "-");
		const file = new File([blob], `frame-${stamp}.png`, {
			type: "image/png",
		});

		const thumb = document.createElement("canvas");
		const thumbSize = 96;
		thumb.width = thumbSize;
		thumb.height = thumbSize;
		const thumbCtx = thumb.getContext("2d");
		let thumbnailUrl: string;
		if (thumbCtx !== null) {
			const side = Math.min(width, height);
			const sx = (width - side) / 2;
			const sy = (height - side) / 2;
			thumbCtx.drawImage(
				canvas,
				sx,
				sy,
				side,
				side,
				0,
				0,
				thumbSize,
				thumbSize,
			);
			thumbnailUrl = thumb.toDataURL("image/png");
		} else {
			thumbnailUrl = canvas.toDataURL("image/png");
		}
		return { file, thumbnailUrl };
	} catch {
		return null;
	}
}
