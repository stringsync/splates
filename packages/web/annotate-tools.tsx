import {
	CircleDotIcon,
	MoveUpRightIcon,
	SlidersHorizontalIcon,
	SquareIcon,
} from "lucide-react";
import type { JSX } from "react";
import type { Tool } from "./annotation";
import type { AudioTool, VideoTool } from "./media-annotation";

/** The image annotator's drawing tools, in the order shown, each with its key. */
export const TOOLS: {
	tool: Tool;
	label: string;
	key: string;
	icon: JSX.Element;
}[] = [
	{ tool: "arrow", label: "Arrow", key: "a", icon: <MoveUpRightIcon /> },
	{ tool: "box", label: "Box", key: "b", icon: <SquareIcon /> },
];

/** The video annotator's tools, in the order shown in the approved mocks. */
export const VIDEO_TOOLS: {
	tool: VideoTool;
	label: string;
	key: string;
	icon: JSX.Element;
}[] = [
	{ tool: "arrow", label: "Arrow", key: "a", icon: <MoveUpRightIcon /> },
	{ tool: "box", label: "Box", key: "b", icon: <SquareIcon /> },
	{ tool: "range", label: "Range", key: "r", icon: <SlidersHorizontalIcon /> },
];

/** The audio annotator's tools, in the order shown in the approved mock. */
export const AUDIO_TOOLS: {
	tool: AudioTool;
	label: string;
	key: string;
	icon: JSX.Element;
}[] = [
	{ tool: "point", label: "Point", key: "p", icon: <CircleDotIcon /> },
	{ tool: "range", label: "Range", key: "r", icon: <SlidersHorizontalIcon /> },
];

/** A control on the dark around the image, in either theme. */
export const LIGHT = "text-white hover:bg-white/15 hover:text-white";
