import { useAui } from "@assistant-ui/react";
import {
	$isDirectiveNode,
	type DirectiveNode,
} from "@assistant-ui/react-lexical";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $dfs, mergeRegister } from "@lexical/utils";
import { Dispatcher } from "core/events";
import { useReactive } from "core/react";
import {
	$addUpdateTag,
	$getNodeByKey,
	$getSelection,
	$isElementNode,
	$isRangeSelection,
	BLUR_COMMAND,
	CLICK_COMMAND,
	COMMAND_PRIORITY_HIGH,
	COMMAND_PRIORITY_LOW,
	CONTROLLED_TEXT_INSERTION_COMMAND,
	CUT_COMMAND,
	DELETE_CHARACTER_COMMAND,
	DELETE_LINE_COMMAND,
	DELETE_WORD_COMMAND,
	type EditorState,
	INSERT_LINE_BREAK_COMMAND,
	INSERT_PARAGRAPH_COMMAND,
	KEY_ARROW_DOWN_COMMAND,
	KEY_ARROW_LEFT_COMMAND,
	KEY_ARROW_RIGHT_COMMAND,
	KEY_ARROW_UP_COMMAND,
	KEY_BACKSPACE_COMMAND,
	KEY_DELETE_COMMAND,
	KEY_ESCAPE_COMMAND,
	type LexicalEditor,
	type LexicalNode,
	type NodeKey,
	PASTE_COMMAND,
	REMOVE_TEXT_COMMAND,
	SELECTION_CHANGE_COMMAND,
} from "lexical";
import { useEffect, useRef } from "react";
import {
	attachmentNumber,
	mediaMarkupNumber,
	type Placed,
	type PlacedMedia,
	shelfOf,
} from "./attachment-chips";
import { AttachmentChips } from "./composer-editor";
import { usePendingMediaNotes } from "./media-note-chips";

/** Clears any armed composer chip highlight in `editor`. */
export function clearArmedChip(editor: LexicalEditor): void {
	armedStore(editor).clear();
}

/** Whether the composer chip with Lexical `nodeKey` is currently armed for deletion. */
export function useIsChipArmed(
	editor: LexicalEditor,
	nodeKey: NodeKey | null,
): boolean {
	const store = armedStore(editor);
	return useReactive(
		store,
		(each) => nodeKey !== null && each.key === nodeKey,
		["changed"],
	);
}

/**
 * Makes each chip one unit for the keyboard, and keeps composer attachments
 * and marked-up media notes in step when any edit removes their chips: an
 * arrow key steps the caret over the whole chip, a first Backspace, Delete or
 * mobile character delete arms an adjacent chip and a second takes it out, and
 * deleting, cutting or replacing over chips removes their backing attachment
 * or markup and renumbers the rest.
 */
export function ChipKeysPlugin(): null {
	const [editor] = useLexicalComposerContext();
	const aui = useAui();
	const { removeGroup } = usePendingMediaNotes();
	const removeMedia = useRef(removeGroup);
	removeMedia.current = removeGroup;
	useEffect(() => {
		const armed = armedStore(editor);
		const arrow = (backward: boolean) => (event: KeyboardEvent) => {
			armed.clear();
			if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) {
				return false;
			}
			const chip = $adjacentChip(backward);
			if (chip === null) {
				return false;
			}
			event.preventDefault();
			if (backward) {
				chip.selectPrevious();
			} else {
				chip.selectNext();
			}
			return true;
		};
		const disarm = () => {
			armed.clear();
			return false;
		};
		const remove = (backward: boolean) => (event: KeyboardEvent | null) => {
			const chip = $adjacentChip(backward);
			if (chip === null) {
				armed.clear();
				$addUpdateTag(USER_EDIT_TAG);
				return false;
			}
			event?.preventDefault();
			const key = chip.getKey();
			if (armed.key !== key) {
				armed.set(key);
				return true;
			}
			armed.clear();
			const item = chip.getDirectiveItem();
			if (item.type === "media-markup") {
				const media = mediaMarkupNumber(item.id);
				if (media === null) {
					chip.remove();
					return true;
				}
				new AttachmentChips(editor).forgetMedia(media);
				removeMedia.current(media.kind, media.at);
				return true;
			}
			const placed = attachmentNumber(item.id);
			if (item.type !== "attachment" || placed === null) {
				chip.remove();
				return true;
			}
			new AttachmentChips(editor).forget(placed);
			const attachment = aui.composer
				.getState()
				.attachments.filter((each) => shelfOf(each.type) === placed.shelf)[
				placed.at - 1
			];
			if (attachment !== undefined) {
				void aui.composer.attachment({ id: attachment.id }).remove();
			}
			return true;
		};
		const markEdit = () => {
			armed.clear();
			$addUpdateTag(USER_EDIT_TAG);
			return false;
		};
		return mergeRegister(
			editor.registerCommand(
				KEY_ARROW_LEFT_COMMAND,
				arrow(true),
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				KEY_ARROW_RIGHT_COMMAND,
				arrow(false),
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				KEY_ARROW_UP_COMMAND,
				disarm,
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				KEY_ARROW_DOWN_COMMAND,
				disarm,
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				KEY_ESCAPE_COMMAND,
				(event) => {
					if (armed.key === null) {
						return false;
					}
					armed.clear();
					event?.preventDefault();
					event?.stopPropagation();
					return true;
				},
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				SELECTION_CHANGE_COMMAND,
				disarm,
				COMMAND_PRIORITY_LOW,
			),
			editor.registerCommand(CLICK_COMMAND, disarm, COMMAND_PRIORITY_LOW),
			editor.registerCommand(BLUR_COMMAND, disarm, COMMAND_PRIORITY_LOW),
			editor.registerCommand(
				KEY_BACKSPACE_COMMAND,
				remove(true),
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				KEY_DELETE_COMMAND,
				remove(false),
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				DELETE_CHARACTER_COMMAND,
				(backward) => remove(backward)(null),
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				DELETE_WORD_COMMAND,
				markEdit,
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				DELETE_LINE_COMMAND,
				markEdit,
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				REMOVE_TEXT_COMMAND,
				markEdit,
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(CUT_COMMAND, markEdit, COMMAND_PRIORITY_HIGH),
			editor.registerCommand(
				CONTROLLED_TEXT_INSERTION_COMMAND,
				markEdit,
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				INSERT_LINE_BREAK_COMMAND,
				markEdit,
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(
				INSERT_PARAGRAPH_COMMAND,
				markEdit,
				COMMAND_PRIORITY_HIGH,
			),
			editor.registerCommand(PASTE_COMMAND, markEdit, COMMAND_PRIORITY_LOW),
			editor.registerUpdateListener(
				({
					editorState,
					prevEditorState,
					tags,
					dirtyElements,
					dirtyLeaves,
				}) => {
					if (armed.key !== null) {
						const stillThere = editorState.read(
							() => $getNodeByKey(armed.key as NodeKey) !== null,
						);
						if (!stillThere || dirtyElements.size > 0 || dirtyLeaves.size > 0) {
							armed.clear();
						}
					}
					if (!tags.has(USER_EDIT_TAG)) {
						return;
					}
					const chips = new AttachmentChips(editor);
					const dropped = droppedAttachments(prevEditorState, editorState);
					if (dropped.length > 0) {
						const state = aui.composer.getState().attachments;
						const ids = dropped.flatMap(({ shelf, at }) => {
							const found = state.filter(
								(each) => shelfOf(each.type) === shelf,
							)[at - 1];
							return found === undefined ? [] : [found.id];
						});
						for (const placed of [...dropped].sort(
							(one, other) => other.at - one.at,
						)) {
							chips.forget(placed);
						}
						for (const id of ids) {
							void aui.composer.attachment({ id }).remove();
						}
					}
					const droppedMedia = droppedMediaMarkups(
						prevEditorState,
						editorState,
					);
					if (droppedMedia.length > 0) {
						for (const placed of [...droppedMedia].sort(
							(one, other) => other.at - one.at,
						)) {
							chips.forgetMedia(placed);
							removeMedia.current(placed.kind, placed.at);
						}
					}
				},
			),
		);
	}, [editor, aui]);
	return null;
}

/** Attachments named by chips in `before` that have no chip left in `after`. */
function droppedAttachments(before: EditorState, after: EditorState): Placed[] {
	const kept = new Set(
		placedIn(after).map(({ shelf, at }) => `${shelf}:${at}`),
	);
	const seen = new Set<string>();
	return placedIn(before).filter(({ shelf, at }) => {
		const key = `${shelf}:${at}`;
		if (kept.has(key) || seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

function placedIn(state: EditorState): Placed[] {
	return state.read(() =>
		$dfs()
			.map(({ node }) => node)
			.filter($isDirectiveNode)
			.filter((node) => node.getDirectiveItem().type === "attachment")
			.flatMap((node) => {
				const placed = attachmentNumber(node.getDirectiveItem().id);
				return placed === null ? [] : [placed];
			}),
	);
}

/** Media markups named by chips in `before` that have no chip left in `after`. */
function droppedMediaMarkups(
	before: EditorState,
	after: EditorState,
): PlacedMedia[] {
	const kept = new Set(
		placedMediaIn(after).map(({ kind, at }) => `${kind}:${at}`),
	);
	const seen = new Set<string>();
	return placedMediaIn(before).filter(({ kind, at }) => {
		const key = `${kind}:${at}`;
		if (kept.has(key) || seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

function placedMediaIn(state: EditorState): PlacedMedia[] {
	return state.read(() =>
		$dfs()
			.map(({ node }) => node)
			.filter($isDirectiveNode)
			.filter((node) => node.getDirectiveItem().type === "media-markup")
			.flatMap((node) => {
				const placed = mediaMarkupNumber(node.getDirectiveItem().id);
				return placed === null ? [] : [placed];
			}),
	);
}
/**
 * The chip a collapsed caret touches on its `backward` or forward side, even
 * from inside its element or at the edge of the text beside it; null when
 * none, or when the selection spans a range.
 */
function $adjacentChip(backward: boolean): DirectiveNode | null {
	const selection = $getSelection();
	if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
		return null;
	}
	const { anchor } = selection;
	const node = anchor.getNode();
	let next: LexicalNode | null = null;
	if ($isDirectiveNode(node)) {
		return node;
	}
	if ($isElementNode(node)) {
		next = node.getChildAtIndex(backward ? anchor.offset - 1 : anchor.offset);
	} else if (
		backward ? anchor.offset === 0 : anchor.offset === node.getTextContentSize()
	) {
		next = backward ? node.getPreviousSibling() : node.getNextSibling();
	}
	return $isDirectiveNode(next) ? next : null;
}

/** Marks a Lexical update driven by a user edit command in the composer. */
const USER_EDIT_TAG = "composer-user-edit";

/** Tracks which composer chip node, if any, is armed for two-step Backspace deletion. */
class ArmedChipStore {
	private readonly dispatcher = new Dispatcher<{ changed: undefined }>();
	readonly events = this.dispatcher.events;
	private armed: NodeKey | null = null;

	get key(): NodeKey | null {
		return this.armed;
	}

	set(key: NodeKey | null): void {
		if (this.armed === key) {
			return;
		}
		this.armed = key;
		this.dispatcher.dispatch("changed");
	}

	clear(): void {
		this.set(null);
	}
}

const armedByEditor = new WeakMap<LexicalEditor, ArmedChipStore>();

function armedStore(editor: LexicalEditor): ArmedChipStore {
	let store = armedByEditor.get(editor);
	if (store === undefined) {
		store = new ArmedChipStore();
		armedByEditor.set(editor, store);
	}
	return store;
}
