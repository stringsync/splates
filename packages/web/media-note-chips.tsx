import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
	createContext,
	type JSX,
	use,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	ForgetMediaMarkup,
	MediaChipFace,
	mediaMarkupNumber,
} from "./attachment-chips";
import { clearArmedChip } from "./chip-keys";
import { ComposerChipPill } from "./composer-chip-pill";
import { type Shown, useLightbox } from "./lightbox";
import { MarkupChipPopover } from "./markup-chip-popover";
import { useMediaAnnotate } from "./media-annotate";
import {
	formatMediaRange,
	type MediaKind,
	type MediaMarkupGroup,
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
 * Inline chip for a marked-up video or audio asset (`[Video 1]`, `[Audio 1]`)
 * inside the composer editor, opening the shared preview popover with View,
 * Edit marks (re-opening the annotator with existing marks), and Remove.
 */
export function MediaMarkupChip({
	name,
	armed = false,
}: {
	name: string;
	armed?: boolean;
}): JSX.Element {
	const placed = mediaMarkupNumber(name);
	const { groups, replaceGroup, removeGroup } = usePendingMediaNotes();
	const forgetMedia = use(ForgetMediaMarkup);
	const [editor] = useLexicalComposerContext();
	const input = useRef<HTMLElement | null>(null);
	const mediaAnnotator = useMediaAnnotate(input);
	const { show, lightbox } = useLightbox();

	const group =
		placed === null
			? undefined
			: groups.find(
					(each) => each.kind === placed.kind && each.at === placed.at,
				);

	if (placed === null || group === undefined) {
		return <span>[{name}]</span>;
	}

	const view = () => {
		if (group.target.url === "") {
			return;
		}
		const shown: Shown = {
			url: group.target.url,
			alt: group.title,
			video: group.kind === "video",
			audio: group.kind === "audio",
		};
		show([shown], 0);
	};

	const edit = async () => {
		input.current = editor.getRootElement();
		const updated = await mediaAnnotator.open(group.target, group.marks);
		if (updated !== null) {
			if (updated.length === 0) {
				forgetMedia(placed);
				removeGroup(placed.kind, placed.at);
			} else {
				replaceGroup(group.groupKey, updated);
			}
			input.current?.focus();
		}
	};

	const remove = () => {
		clearArmedChip(editor);
		forgetMedia(placed);
		removeGroup(placed.kind, placed.at);
	};

	const rows = group.notes.map((note) => {
		const range = formatMediaRange(note.time, note.end);
		return {
			id: note.id,
			tag: note.stem ? `${note.stem} ${range}` : range,
			text: note.note,
		};
	});

	return (
		<ComposerChipPill label={name} armed={armed} onDismiss={remove}>
			<MarkupChipPopover
				trigger={<MediaChipFace {...placed} marked />}
				title={group.title}
				kind={group.kind}
				heading={group.title}
				thumbnailUrl={group.thumbnailUrl}
				notes={rows}
				canView={group.target.url !== ""}
				onView={view}
				onEdit={() => void edit()}
				onRemove={remove}
			/>
			{lightbox}
			{mediaAnnotator.annotate}
		</ComposerChipPill>
	);
}

/** Reads and mutates the active conversation's pending media notes. */
export function usePendingMediaNotes(): {
	key: string | null;
	store: PendingMediaNotes;
	notes: readonly PendingMediaNote[];
	groups: readonly MediaMarkupGroup[];
	add: (notes: readonly PendingMediaNote[]) => void;
	replaceGroup: (groupKey: string, notes: readonly PendingMediaNote[]) => void;
	removeGroup: (kind: MediaKind, at: number) => void;
	notesForAttachment: (file: File) => PendingMediaNote[];
	replaceAttachmentNotes: (
		file: File,
		notes: readonly PendingMediaNote[],
	) => void;
	removeAttachmentNotes: (file: File) => void;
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

	const groups = key === null ? [] : store.groups(key);

	return {
		key,
		store,
		notes,
		groups,
		add: (added) => {
			if (key !== null) {
				store.add(key, added);
			}
		},
		replaceGroup: (groupKey, updated) => {
			if (key !== null) {
				store.replaceGroup(key, groupKey, updated);
			}
		},
		removeGroup: (kind, at) => {
			if (key !== null) {
				store.removeGroup(key, kind, at);
			}
		},
		notesForAttachment: (file) =>
			key === null ? [] : store.notesForAttachment(key, file),
		replaceAttachmentNotes: (file, updated) => {
			if (key !== null) {
				store.replaceAttachmentNotes(key, file, updated);
			}
		},
		removeAttachmentNotes: (file) => {
			if (key !== null) {
				store.removeAttachmentNotes(key, file);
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
