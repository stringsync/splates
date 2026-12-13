import { parseInlineArtifactRef } from "@splates/server/artifacts/browser";
import { elsewhereMention, MENTION } from "@splates/server/board/browser";
import { ArchiveIcon, FolderGit2Icon } from "lucide-react";
import { type MarkdownToJSX, Markdown as Render } from "markdown-to-jsx/react";
import {
	Children,
	type ComponentProps,
	isValidElement,
	type JSX,
	memo,
	type ReactNode,
	useContext,
	useState,
} from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#web/components/ui/dialog.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#web/components/ui/table.tsx";
import { cn } from "#web/lib/utils.ts";
import { Board, still } from "./board";
import { CopyableCode, CopyablePre } from "./copyable-code";
import { DiagramView } from "./diagram-view";
import { evalProposalOf } from "./eval-proposal";
import { EvalProposalCard } from "./eval-proposal-card";
import { evalReportOf } from "./eval-report";
import { EvalReportCard } from "./eval-report-card";
import { FinishedReferences } from "./finished-references";
import { isAudioPath, isVideoPath } from "./inline-media";
import { GROUP } from "./lightbox";
import { Alt, Gallery, joinImageRuns, Media, picturedIn } from "./media";
import { NamedContext } from "./mentioned";
import { todoAddress } from "./page-address";
import { placeKey, projectUrl, shownProject } from "./project-places";
import { TaskChip } from "./reference-chip";

export interface MarkdownProps {
	text: string;
	/** Added to the wrapping `<div>`, for margins and the like. */
	className?: string;
	/**
	 * A card's two-line glimpse: every block at the size of the text around
	 * it and with no margins, so the lines that show are the content's.
	 */
	preview?: boolean;
	/**
	 * One line within other text, as a question's subject or a choice: its
	 * emphasis, code and links, but no paragraph, in a `<span>`.
	 */
	inline?: boolean;
	/**
	 * Links drawn as their text, for markdown inside a control such as a
	 * button, where a link would be one control inside another.
	 */
	unlinked?: boolean;
	/**
	 * Whether this block owns its own lightbox gallery group; pass false when an
	 * enclosing container (such as a terminal card timeline) groups media across
	 * multiple Markdown blocks.
	 */
	grouped?: boolean;
}

/**
 * Renders GitHub-flavored markdown, including nested lists, tables and task lists.
 */
export const Markdown = memo(function Markdown({
	text,
	className,
	preview = false,
	inline = false,
	unlinked = false,
	grouped = true,
}: MarkdownProps): JSX.Element {
	const named = useContext(NamedContext);
	const linked = linkMentions(linkElsewhere(linkTasks(text), named.projects));
	if (inline) {
		return (
			<span className={cn("min-w-0 break-words", className)}>
				<Render options={unlinked ? UNLINKED : INLINE}>{linked}</Render>
			</span>
		);
	}
	// The lightbox steps through the screenshots of one document.
	return (
		<div
			{...(grouped ? { [GROUP]: "" } : {})}
			className={cn(
				"min-w-0 break-words",
				preview &&
					"max-h-[2lh] overflow-hidden [&_*]:my-0! [&_*]:mt-0! [&_*]:mb-0! [&_*]:text-[length:inherit] [&_*]:normal-case [&_*]:tracking-normal [&_pre]:p-0 [&_pre]:bg-transparent",
				className,
			)}
		>
			<Render options={preview ? GLIMPSE : OPTIONS}>
				{outsideCode(linked, joinImageRuns)}
			</Render>
		</div>
	);
});

// Every level renders as the same mixed-case semibold line, with room above
// and no underline: the documents this renders sit inside a card or a dialog
// that already carries the real title, so a heading here is a section marker,
// not a hierarchy. The tag still says the level for a reader.
export const HEADING = "mt-6 mb-2 first:mt-0 font-semibold text-[0.95rem]";

const OPTIONS: MarkdownToJSX.Options = {
	// Markup in a todo or a plan is shown as typed, never as elements.
	disableParsingRawHTML: true,
	forceBlock: true,
	overrides: {
		h1: heading("h1"),
		h2: heading("h2"),
		h3: heading("h3"),
		h4: heading("h4"),
		h5: heading("h5"),
		h6: heading("h6"),
		p: {
			component: Paragraph,
			props: { className: "my-3 first:mt-0 last:mb-0 leading-relaxed" },
		},
		ul: {
			props: {
				className:
					"my-3 list-disc space-y-2 pl-5 leading-relaxed first:mt-0 last:mb-0",
			},
		},
		// A checklist item gives up its bullet to the box, and fades once ticked.
		li: {
			props: {
				className:
					"has-[>input]:-ml-5 has-[>input]:list-none has-[>input:checked]:opacity-50",
			},
		},
		ol: {
			props: {
				className:
					"my-3 list-decimal space-y-2 pl-5 leading-relaxed first:mt-0 last:mb-0",
			},
		},
		blockquote: {
			props: { className: "my-1 border-l-2 pl-3 text-muted-foreground" },
		},
		pre: Pre,
		code: {
			props: {
				className:
					"rounded bg-current/10 px-1 [pre_&]:p-0 [pre_&]:bg-transparent",
			},
		},
		table: Table,
		thead: TableHeader,
		tbody: TableBody,
		tr: TableRow,
		th: { component: TableHead, props: { className: "h-auto px-2 py-1" } },
		td: {
			component: TableCell,
			props: { className: "px-2 py-1 whitespace-normal" },
		},
		hr: { props: { className: "my-3" } },
		a: Link,
		img: Image,
		input: Checkbox,
	},
};

/** A card's glimpse names its images rather than squeezing them into two lines. */
const GLIMPSE: MarkdownToJSX.Options = {
	...OPTIONS,
	overrides: { ...OPTIONS.overrides, img: Alt },
};

/** One line within other text, wrapped in nothing of its own. */
const INLINE: MarkdownToJSX.Options = {
	...OPTIONS,
	forceBlock: false,
	forceInline: true,
	wrapper: null,
};

/** One line inside a control, its links and mentions as plain text. */
const UNLINKED: MarkdownToJSX.Options = {
	...INLINE,
	overrides: { ...OPTIONS.overrides, a: Unlinked },
};

function heading(tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
	return { component: tag, props: { className: HEADING } };
}

/** Where a mention of task `#N` links to, read back by `mentionIn`; `#task-N` reads back too. */
const TODO_LINK = /^#(?:todo|task)-(\d+)$/;

/**
 * Links task numbers such as `#404` outside code.
 */
export function linkMentions(text: string): string {
	return outsideCode(text, (prose) =>
		prose.replace(MENTION, "[#$1](#todo-$1)"),
	);
}

// Where a mention of another project's task links to, read back by elsewhereIn.
const ELSEWHERE_LINK = /^#todo-(\d+)&project=([^&]+)$/;

/** Links task numbers qualified by another project, such as `wren #404`. */
export function linkElsewhere(
	text: string,
	projects: readonly { slug: string }[],
): string {
	const own = placeKey(shownProject());
	const others = projects
		.map((project) => project.slug)
		.filter((slug) => slug !== own);
	const elsewhere = elsewhereMention(others);
	if (elsewhere === null) {
		return text;
	}
	return outsideCode(text, (prose) =>
		prose.replace(elsewhere, (_, called: string, id: string) => {
			const slug =
				others.find((each) => each.toLowerCase() === called.toLowerCase()) ??
				called;
			return `[${slug} \\#${id}](#todo-${id}&project=${encodeURIComponent(slug)})`;
		}),
	);
}

/** The other project's task a link written by `linkElsewhere` names, or null. */
export function elsewhereIn(
	href: string | undefined,
): { project: string; id: number } | null {
	const link = ELSEWHERE_LINK.exec(href ?? "");
	return link === null
		? null
		: { project: decodeURIComponent(link[2] ?? ""), id: Number(link[1]) };
}

/** A fenced block or inline code, kept by a split as its odd parts. */
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;

/** `text` with `change` made to each stretch of it outside code. */
export function outsideCode(
	text: string,
	change: (prose: string) => string,
): string {
	return text
		.split(CODE)
		.map((part, i) =>
			// The odd parts are the code the split kept, left as written.
			i % 2 === 1 ? part : change(part),
		)
		.join("");
}

/** Where a mention of a task links to, read back by `taskIn`. */
const TASK_LINK = /^#task=(.+)$/;

/** A task's branch, `task/<name>`, and the name in it. */
const TASK_BRANCH = /^task\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;

/**
 * A task's branch standing as a word of its own in prose, not inside a path,
 * a link or another word: `src/task/a`, `=task/a`, `task/a.ts`.
 */
const TASK_WORD =
	/(?<![\w/.=#@[-])task\/([a-z0-9]+(?:-[a-z0-9]+)*)(?![\w/\]-]|\.\w)/g;

/**
 * `text` with each task it mentions by its branch, `task/<name>`, made a link
 * that `taskIn` reads back, so it draws as the task's chip: in prose, or as
 * inline code holding the branch alone.
 */
export function linkTasks(text: string): string {
	return text
		.split(CODE)
		.map((part, i) => {
			// CODE has a capture group, so the split keeps the code at odd indexes.
			if (i % 2 === 0) {
				return part.replace(TASK_WORD, (_, task: string) => taskLink(task));
			}
			const task = TASK_BRANCH.exec(/^`([^`\n]*)`$/.exec(part)?.[1] ?? "")?.[1];
			return task === undefined ? part : taskLink(task);
		})
		.join("");
}

function taskLink(task: string): string {
	return `[${task}](#task=${encodeURIComponent(task)})`;
}

/** The task a link written by `linkTasks` mentions, or null for another. */
export function taskIn(href: string | undefined): string | null {
	const link = TASK_LINK.exec(href ?? "");
	return link === null ? null : decodeURIComponent(link[1] ?? "");
}

/**
 * Plain `text`, as the person typed it, with each `#N` in it a `Mention`.
 */
export function Mentioned({ text }: { text: string }): JSX.Element {
	// Split on the mention's own group, so the odd parts are the ids.
	const parts = text.split(new RegExp(MENTION.source));
	return (
		<>
			{parts.map((part, i) =>
				i % 2 === 1 ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: the parts never move
					<Mention key={i} id={Number(part)} />
				) : (
					part
				),
			)}
		</>
	);
}

/** The todo a link written by `linkMentions` mentions, or null for another. */
export function mentionIn(href: string | undefined): number | null {
	const mention = TODO_LINK.exec(href ?? "");
	return mention ? Number(mention[1]) : null;
}

/** Opens a numbered task on the board or in its saved finished record. */
export function Mention({ id }: { id: number }): JSX.Element {
	const board = useContext(Board);
	const todo = board.todos.find((each) => each.id === id);
	const saved = useContext(FinishedReferences).find(
		(each) => each.id === id || each.took.some((taken) => taken.id === id),
	);
	if (!board.linked) {
		return <span>#{id}</span>;
	}
	if (todo === undefined && saved === undefined) {
		return <GoneMention id={id} />;
	}
	return (
		<button
			type="button"
			{...still}
			onClick={(event) => {
				event.stopPropagation();
				if (todo !== undefined) {
					board.open(id);
				} else if (saved !== undefined) {
					board.openTask(saved.task);
				}
			}}
			title={todo?.subject ?? saved?.subject}
			className="relative cursor-pointer font-medium underline decoration-dotted underline-offset-2 hover:decoration-solid"
		>
			#{id}
		</button>
	);
}

/** A mentioned task no record is kept of: a tap says so rather than doing nothing. */
function GoneMention({ id }: { id: number }): JSX.Element {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button
				type="button"
				{...still}
				onClick={(event) => {
					event.stopPropagation();
					setOpen(true);
				}}
				title={`#${id} is archived: merged or removed`}
				className="inline-flex cursor-pointer items-baseline gap-0.5 text-muted-foreground"
			>
				<ArchiveIcon aria-hidden className="size-3 self-center" />
				<span className="line-through">#{id}</span>
			</button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent onClick={(event) => event.stopPropagation()}>
					<DialogHeader>
						<DialogTitle>#{id} is archived</DialogTitle>
						<DialogDescription>
							This task merged or was removed, and its record is no longer kept.
						</DialogDescription>
					</DialogHeader>
				</DialogContent>
			</Dialog>
		</>
	);
}

/**
 * A task of another project, mentioned as `wren #404`: the project's
 * name before its number, and a tap opens it on that project's board.
 */
export function ElsewhereMention({
	project,
	id,
}: {
	project: string;
	id: number;
}): JSX.Element {
	const url = new URL(projectUrl({ slug: project }));
	url.hash = todoAddress(id);
	return (
		<a
			href={url.toString()}
			{...still}
			onClick={(event) => event.stopPropagation()}
			title={`#${id} in ${project}, another project`}
			className="inline-flex items-baseline gap-1 font-medium underline decoration-dotted underline-offset-2 hover:decoration-solid"
		>
			<FolderGit2Icon
				aria-hidden
				className="size-3 self-center text-muted-foreground"
			/>
			<span className="text-muted-foreground">{project}</span>#{id}
		</a>
	);
}

/** A link opens in a new tab, so the page keeps its place. */
function Link(props: ComponentProps<"a">): JSX.Element {
	const mention = mentionIn(props.href);
	if (mention !== null) {
		return <Mention id={mention} />;
	}
	const elsewhere = elsewhereIn(props.href);
	if (elsewhere !== null) {
		return <ElsewhereMention {...elsewhere} />;
	}
	const task = taskIn(props.href);
	if (task !== null) {
		return <TaskChip task={task} inline />;
	}
	return (
		<a
			{...props}
			target="_blank"
			rel="noreferrer noopener"
			className="break-all underline"
		/>
	);
}

/** A link's text alone, as a link cannot sit inside another control. */
function Unlinked({ children }: ComponentProps<"a">): JSX.Element {
	return <span>{children}</span>;
}

/** A paragraph of images and nothing else is drawn as one gallery card. */
function Paragraph(props: ComponentProps<"p">): JSX.Element {
	if (hasInlineArtifact(props.children)) {
		return <div className={props.className}>{props.children}</div>;
	}
	const pictured = picturedIn(props.children, (child) => child.type === Image);
	if (pictured !== null) {
		return (
			<div className={props.className}>
				<Gallery items={pictured} />
			</div>
		);
	}
	return <p {...props} />;
}

function hasInlineArtifact(children: ReactNode): boolean {
	return Children.toArray(children).some(
		(child) =>
			isValidElement<Record<string, unknown>>(child) &&
			child.type === Image &&
			typeof child.props.src === "string" &&
			(parseInlineArtifactRef(child.props.src) !== null ||
				isVideoPath(child.props.src) ||
				isAudioPath(child.props.src)),
	);
}

/** An image shows what it names, when that is a file splates holds. */
function Image({ src, alt }: ComponentProps<"img">): JSX.Element {
	return <Media src={src} alt={alt} />;
}

/**
 * A fenced `d2` block is drawn as a diagram, an `eval` block as the eval
 * card, and an `eval-report` block as a run report card; any other fence stays code.
 */
function Pre(props: ComponentProps<"pre">): JSX.Element {
	const copyable = useContext(CopyableCode);
	const code = Children.toArray(props.children)[0];
	if (isValidElement<ComponentProps<"code">>(code)) {
		const source = code.props.children;
		const className = code.props.className ?? "";
		if (
			/\blang-d2\b/.test(className) &&
			typeof source === "string" &&
			source.trim() !== ""
		) {
			return <DiagramView source={source.trim()} />;
		}
		const proposal =
			/\blang-eval(?![\w-])/.test(className) && typeof source === "string"
				? evalProposalOf(source)
				: null;
		if (proposal !== null) {
			return <EvalProposalCard proposal={proposal} />;
		}
		const report =
			/\blang-eval-report\b/.test(className) && typeof source === "string"
				? evalReportOf(source)
				: null;
		if (report !== null) {
			return <EvalReportCard report={report} />;
		}
	}
	if (copyable) {
		return (
			<CopyablePre text={textOf(props.children).replace(/\n$/, "")}>
				<pre
					{...props}
					className="min-w-0 flex-1 overflow-x-auto p-3 text-xs"
				/>
			</CopyablePre>
		);
	}
	return (
		<pre
			{...props}
			className="my-2 overflow-x-auto rounded bg-current/8 p-3 text-xs"
		/>
	);
}

/** The text a node renders, for a code block's copy. */
function textOf(node: ReactNode): string {
	if (typeof node === "string" || typeof node === "number") {
		return String(node);
	}
	if (isValidElement<{ children?: ReactNode }>(node)) {
		return textOf(node.props.children);
	}
	return Children.toArray(node).map(textOf).join("");
}

/** A checklist box only reports: the document is the agent's to tick. */
function Checkbox(props: ComponentProps<"input">): JSX.Element {
	return (
		<input {...props} disabled className="mr-1.5 align-[-0.1em]" readOnly />
	);
}
