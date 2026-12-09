import { AudioLinesIcon, FilmIcon, XIcon } from "lucide-react";
import {
	createContext,
	type JSX,
	useContext,
	useEffect,
	useState,
} from "react";
import {
	formatNoteChipMeta,
	type PendingMediaNote,
	type PendingMediaNotes,
	pendingMediaNotes,
} from "./media-annotation";

export interface MediaNotesBinding {
	/** Conversation or draft key scoping pending notes in `store`. */
	key: string;
	store?: PendingMediaNotes;
	/** Sends pending media notes when the composer text itself is empty. */
	sendOnlyNotes?: () => void;
}

/**
 * Provides the active conversation's pending media notes key and store to the
 * composer and any media annotator opened inside it.
 */
export const MediaNotesContext = createContext<MediaNotesBinding | null>(null);

/**
 * Pending media annotation chips shown at the top of the composer shell until
 * the next message is sent, matching `compose.png`.
 */
export function MediaNoteChips(): JSX.Element | null {
	const { notes, remove } = usePendingMediaNotes();
	if (notes.length === 0) {
		return null;
	}
	return (
		<ul
			aria-label="Pending media notes"
			data-slot="media-note-chips"
			className="flex w-full basis-full flex-wrap gap-2 px-1.5 pt-1 pb-1.5"
		>
			{notes.map((note) => {
				const meta = formatNoteChipMeta(note);
				const body = note.note.trim();
				return (
					<li
						key={note.id}
						className="group flex max-w-full items-center gap-2.5 rounded-xl border border-foreground/10 bg-background py-1.5 pr-2 pl-1.5 shadow-2xs"
					>
						{note.thumbnailUrl !== undefined ? (
							<img
								src={note.thumbnailUrl}
								alt=""
								className="size-9 shrink-0 rounded-lg object-cover"
							/>
						) : (
							<span
								aria-hidden
								className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
							>
								{note.mediaKind === "audio" ? (
									<AudioLinesIcon className="size-4" />
								) : (
									<FilmIcon className="size-4" />
								)}
							</span>
						)}
						<div className="flex min-w-0 items-baseline gap-2">
							<span className="shrink-0 font-medium text-foreground text-sm tabular-nums">
								{meta}
							</span>
							{body !== "" && (
								<span className="max-w-56 truncate text-muted-foreground text-sm">
									{body}
								</span>
							)}
						</div>
						<button
							type="button"
							aria-label={`Remove note ${meta}`}
							onClick={() => remove(note.id)}
							className="ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground"
						>
							<XIcon className="size-3.5" />
						</button>
					</li>
				);
			})}
		</ul>
	);
}

/** Reads and mutates the active conversation's pending media notes. */
export function usePendingMediaNotes(): {
	notes: readonly PendingMediaNote[];
	add: (notes: readonly PendingMediaNote[]) => void;
	remove: (id: string) => void;
	clear: () => void;
	sendOnlyNotes: (() => void) | undefined;
} {
	const binding = useContext(MediaNotesContext);
	const store = binding?.store ?? pendingMediaNotes;
	const key = binding?.key ?? null;
	const [notes, setNotes] = useState<readonly PendingMediaNote[]>(() =>
		key === null ? [] : store.read(key),
	);

	useEffect(() => {
		if (key === null) {
			setNotes([]);
			return;
		}
		setNotes(store.read(key));
		return store.events.on("changed", (changedKey) => {
			if (changedKey === key) {
				setNotes(store.read(key));
			}
		});
	}, [store, key]);

	return {
		notes,
		add: (added) => {
			if (key !== null) {
				store.add(key, added);
			}
		},
		remove: (id) => {
			if (key !== null) {
				store.remove(key, id);
			}
		},
		clear: () => {
			if (key !== null) {
				store.clear(key);
			}
		},
		sendOnlyNotes: binding?.sendOnlyNotes,
	};
}
