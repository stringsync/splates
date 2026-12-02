import { TriangleAlertIcon } from "lucide-react";
import { type JSX, useEffect, useId, useMemo, useState } from "react";
import { ApiError } from "./api";
import { D2_DRAW, type D2Draw } from "./d2-draw";
import { ITEM, type Shown, useLightbox } from "./lightbox";

type DiagramState =
	| { status: "loading" }
	| { status: "drawn"; svg: string }
	| { status: "error"; error: string };

/**
 * A D2 diagram drawn as SVG in the browser; its source shows as code while it
 * loads, or under a compile-error banner when D2 rejects it.
 */
export function DiagramView({
	source,
	drawer = D2_DRAW,
}: {
	source: string;
	drawer?: Pick<D2Draw, "draw">;
}): JSX.Element {
	const salt = useId().replace(/[^a-zA-Z0-9]/g, "");
	const [state, setState] = useState<DiagramState>({ status: "loading" });
	useEffect(() => {
		let live = true;
		setState({ status: "loading" });
		drawer
			.draw(source, salt)
			.then((svg) => {
				if (live) {
					setState({ status: "drawn", svg });
				}
			})
			.catch((reason: unknown) => {
				if (live && reason instanceof ApiError) {
					setState({
						status: "error",
						error:
							reason.message.trim() !== ""
								? reason.message.trim()
								: "Could not render diagram",
					});
				}
			});
		return () => {
			live = false;
		};
	}, [source, salt, drawer]);
	const svg = state.status === "drawn" ? state.svg : null;
	const error = state.status === "error" ? state.error : null;
	const { open, lightbox } = useLightbox();
	// The lightbox loads an image from a URL, so the drawn SVG is served from a blob.
	const url = useMemo(
		() =>
			svg === null
				? null
				: URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })),
		[svg],
	);
	useEffect(
		() => () => {
			if (url !== null) {
				URL.revokeObjectURL(url);
			}
		},
		[url],
	);
	if (error !== null) {
		return (
			<div className="min-w-0 overflow-hidden rounded-md border border-destructive/35">
				<div
					role="alert"
					className="flex items-start gap-1.5 border-destructive/20 border-b bg-destructive/[0.07] px-2.5 py-1.5 text-destructive text-xs leading-snug"
				>
					<TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
					<div className="min-w-0">
						<span className="font-medium">D2 diagram failed to render: </span>
						<span className="whitespace-pre-wrap break-words font-mono">
							{error}
						</span>
					</div>
				</div>
				<pre className="m-0 overflow-x-auto p-2 text-xs">
					<code>{source}</code>
				</pre>
			</div>
		);
	}
	if (svg === null || url === null) {
		return (
			<pre className="overflow-x-auto rounded-md border p-2 text-xs">
				<code>{source}</code>
			</pre>
		);
	}
	const shown: Shown = {
		url,
		alt: "diagram",
		video: false,
		name: "diagram.svg",
	};
	return (
		<>
			<button
				type="button"
				aria-label="diagram"
				className="block w-full cursor-zoom-in overflow-x-auto text-left [&>svg]:h-auto [&>svg]:max-w-full"
				{...{ [ITEM]: JSON.stringify(shown) }}
				onClick={(event) => open(event.currentTarget)}
				// biome-ignore lint/security/noDangerouslySetInnerHtml: SVG compiled from the card's own D2 source
				dangerouslySetInnerHTML={{ __html: svg }}
			/>
			{lightbox}
		</>
	);
}
