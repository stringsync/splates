import type { TriggerAdapter, TriggerItem } from "@assistant-ui/react";
import { useContext, useRef, useState } from "react";
import { ThreadExtrasContext } from "#web/components/assistant-ui/elements/thread-context.aui.ts";
import { serialize } from "./composer-chips";
import { type Pick, pathPicks, type Source, type Sources } from "./mentions";
import { REFERENCE_DEBOUNCE } from "./reference-search";
import type { References } from "./references";

/**
 * The categories of the composer's `#` a plain box offers too: what an
 * answer can point at. A directive is a whole message's, and an action runs
 * rather than writes.
 */
const POINTED_AT = new Set([
	"todo",
	"task",
	"system",
	"project",
	"conversation",
	"rec",
]);

/**
 * What `@` and `#` offer in a plain box inside a thread, such as a card's
 * answer: the thread's own, as its composer offers them, written as the
 * composer's chips are sent; nothing outside a thread. The same sources
 * for the box's life, each searching what the thread offers as it is typed
 * in, so the board changing keeps the list where it is.
 */
export function useThreadSources(): Sources {
	const extras = useContext(ThreadExtrasContext);
	const latest = useRef(extras);
	latest.current = extras;
	const [sources] = useState<Sources>(() => ({
		"@": paths(() => latest.current.mentions),
		"#": pointers(() => latest.current.references),
	}));
	return sources;
}

function paths(adapter: () => TriggerAdapter | undefined): Source {
	return {
		search: (query) =>
			pathPicks((adapter()?.search?.(query) ?? []).map((item) => item.id)),
	};
}

/**
 * What `#` points at, pre-indexed and grouped by match type with each section
 * capped so large finished-task lists stay fast.
 */
function pointers(offered: () => References | undefined): Source {
	return {
		debounce: REFERENCE_DEBOUNCE,
		search: (query) => {
			const references = offered();
			if (references === undefined) {
				return [];
			}
			const { sections } = references.search(query, { allowed: POINTED_AT });
			return sections.flatMap((section) =>
				section.items.flatMap((item) =>
					pick(references, item, {
						id: section.id,
						label: section.label,
						total: section.total,
					}),
				),
			);
		},
	};
}

function pick(
	references: References,
	item: TriggerItem,
	section: { id: string; label: string; total: number },
): Pick[] {
	const chip = references.chip(item);
	return chip === null
		? []
		: [
				{
					id: item.id,
					label: item.label,
					description: item.description,
					icon: references.icon(item),
					written: `${serialize(chip)} `,
					section,
				},
			];
}
