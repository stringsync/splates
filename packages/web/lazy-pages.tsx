import { aborts } from "core/abort";
import { messageOf } from "core/error";
import { SystemWallClock } from "core/time";
import {
	Component,
	type ComponentType,
	type JSX,
	lazy,
	type ReactNode,
	Suspense,
	useState,
} from "react";
import { expiring, WAITS } from "./api";
import { ReadFailed, StillWaiting } from "./countdown";
import {
	CardGridSkeleton,
	DetailFeedSkeleton,
	StackedBlocksSkeleton,
} from "./loading-skeleton";

const wallClock = new SystemWallClock();

/**
 * A page that loads when it is first opened rather than with the app. A slow
 * load counts down as any read does, and one that fails says so with Try
 * again rather than leaving the page blank.
 */
export function onDemand<Props extends object>(
	load: () => Promise<{ default: ComponentType<Props> }>,
	fallback?: ReactNode,
): (props: Props) => JSX.Element {
	let Loaded: ComponentType<Props> | null = null;
	const loaded = () =>
		lazy(async () => {
			const timeout = expiring(WAITS.load);
			try {
				const module = await aborts.race(timeout.signal, load());
				Loaded = module.default;
				return module;
			} catch (error) {
				reloadForNewBuild(error);
				throw error;
			} finally {
				timeout.dispose();
			}
		});
	return function OnDemand(props: Props): JSX.Element {
		// A rejected chunk stays rejected in its `lazy`: Try again makes another.
		const [{ Page, attempt, cached }, setTry] = useState(() => ({
			Page: Loaded ?? loaded(),
			attempt: 0,
			cached: Loaded !== null,
		}));
		if (cached) {
			/* biome-ignore lint/suspicious/noExplicitAny: Props only ties load to the component */
			return <Page {...(props as any)} />;
		}
		return (
			<ChunkFailed
				key={attempt}
				onRetry={() =>
					setTry({ Page: loaded(), attempt: attempt + 1, cached: false })
				}
			>
				<Suspense fallback={fallback ?? <StillWaiting within={WAITS.load} />}>
					{/* biome-ignore lint/suspicious/noExplicitAny: Props only ties load to the component */}
					<Page {...(props as any)} />
				</Suspense>
			</ChunkFailed>
		);
	};
}

const RELOADED_AT = "chunk-reloaded-at";

/**
 * A tab left open across a server restart holds a script that names chunks
 * only the old build had, so its import fails for good. Reloading fetches the
 * new script; at most once a minute, so a chunk that is truly gone shows the
 * error rather than looping.
 */
function reloadForNewBuild(
	error: unknown,
	reload: () => void = () => location.reload(),
): void {
	if (!(error instanceof TypeError)) {
		return;
	}
	if (!/dynamically imported module/i.test(error.message)) {
		return;
	}
	const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
	if (wallClock.now() - last < 60_000) {
		return;
	}
	sessionStorage.setItem(RELOADED_AT, String(wallClock.now()));
	reload();
}

/** What `onDemand` shows in place of a chunk that failed or never came. */
class ChunkFailed extends Component<
	{ children: ReactNode; onRetry: () => void },
	{ failed: string | null }
> {
	override state: { failed: string | null } = { failed: null };

	static getDerivedStateFromError(error: unknown): { failed: string } {
		return {
			failed:
				error instanceof DOMException && error.name === "TimeoutError"
					? `no answer in ${WAITS.load.ms / 1000}s`
					: messageOf(error),
		};
	}

	override render(): ReactNode {
		const { failed } = this.state;
		return failed === null ? (
			this.props.children
		) : (
			<ReadFailed
				error={`Couldn't load this part of the page: ${failed}. Reload the page if it keeps failing.`}
				onRetry={this.props.onRetry}
			/>
		);
	}
}

export const BillingPage = onDemand(
	async () => ({
		default: (await import("./billing")).BillingPage,
	}),
	<StackedBlocksSkeleton
		label="Loading billing"
		waiting={{ within: WAITS.load }}
	/>,
);
export const SetupPage = onDemand(
	async () => ({
		default: (await import("./setup-page")).SetupPage,
	}),
	<CardGridSkeleton label="Loading setup" waiting={{ within: WAITS.load }} />,
);
export const StatsPage = onDemand(
	async () => ({
		default: (await import("./stats")).StatsPage,
	}),
	<StackedBlocksSkeleton
		label="Loading stats"
		waiting={{ within: WAITS.load }}
	/>,
);
export const ShipsPage = onDemand(
	async () => ({
		default: (await import("./ships-page")).ShipsPage,
	}),
	<CardGridSkeleton
		label="Loading ships"
		checkbox
		waiting={{ within: WAITS.load }}
	/>,
);
export const ChangelogPage = onDemand(
	async () => ({
		default: (await import("./changelog-page")).ChangelogPage,
	}),
	<DetailFeedSkeleton
		label="Loading changelog"
		waiting={{ within: WAITS.load }}
	/>,
);
export const RigsPage = onDemand(
	async () => ({
		default: (await import("./rigs-page")).RigsPage,
	}),
	<CardGridSkeleton label="Loading rigs" waiting={{ within: WAITS.load }} />,
);
export const RecPage = onDemand(
	async () => ({
		default: (await import("./rec-page")).RecPage,
	}),
	<DetailFeedSkeleton
		label="Loading recordings"
		waiting={{ within: WAITS.load }}
	/>,
);
export const SignalsPage = onDemand(
	async () => ({
		default: (await import("./signals-page")).SignalsPage,
	}),
	<CardGridSkeleton label="Loading signals" waiting={{ within: WAITS.load }} />,
);
export const WorkflowsPage = onDemand(
	async () => ({
		default: (await import("./workflows-page")).WorkflowsPage,
	}),
	<CardGridSkeleton
		label="Loading workflows"
		waiting={{ within: WAITS.load }}
	/>,
);

export const BackgroundPane = onDemand(
	async () => ({
		default: (await import("./background-pane")).BackgroundPane,
	}),
	<DetailFeedSkeleton
		label="Loading output"
		blocks={1}
		waiting={{ within: WAITS.load }}
		className="p-4"
	/>,
);

export const MergeOutputPane = onDemand(
	async () => ({
		default: (await import("./background-pane")).MergeOutputPane,
	}),
	<DetailFeedSkeleton
		label="Loading merge output"
		blocks={1}
		waiting={{ within: WAITS.load }}
		className="p-4"
	/>,
);

export const Todos = onDemand(
	async () => ({
		default: (await import("./todos")).Todos,
	}),
	<CardGridSkeleton label="Loading board" waiting={{ within: WAITS.load }} />,
);
export const Lightbox = onDemand(async () => ({
	default: (await import("./lightbox-dialog")).Lightbox,
}));
export const Annotate = onDemand(async () => ({
	default: (await import("./annotate-dialog")).Annotate,
}));
export const MediaAnnotate = onDemand(async () => ({
	default: (await import("./media-annotate-dialog")).MediaAnnotate,
}));

export const AutopickPage = onDemand(
	async () => ({
		default: (await import("./autopick-page")).AutopickPage,
	}),
	<StackedBlocksSkeleton
		label="Loading autopick"
		waiting={{ within: WAITS.load }}
	/>,
);
