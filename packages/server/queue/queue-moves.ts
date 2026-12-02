import type { Tasks } from "../board";
import { fail } from "../exit";
import { queueOrder } from "./order";

/**
 * Moves tasks within the queue, saying nothing: what the page's drag does
 * with the board's `tasks`.
 */
export class QueueMoves {
	constructor(private readonly tasks: Tasks) {}

	/**
	 * Moves queued task `id` to `position` in the queue, from 1 for the next
	 * to start, past the end meaning the end. What it is blocked by still
	 * goes first, so it lands as near there as its links allow.
	 */
	async move(id: number, position: number): Promise<void> {
		if (!Number.isInteger(position) || position <= 0) {
			fail("usage", `'${position}' is not a position: 1 is the next to start`, {
				number: id,
				position,
			});
		}
		const all = (await this.tasks.all()).map((task) => task.state);
		const task = all.find((each) => each.id === id);
		if (task?.stage !== "queued" || task.takenBy !== null) {
			fail("not_found", `task ${id} is not waiting in the queue`, {
				number: id,
			});
		}
		const order = queueOrder(all).filter((each) => each.id !== id);
		const at = order[position - 1];
		const last = order.at(-1);
		const target = at === undefined ? (last?.position ?? 0) + 1 : at.position;
		// Moving down, the task leaves its place first, so every one between
		// moves up one: what was at `target` is then one higher.
		await this.tasks.move(id, task.position < target ? target - 1 : target);
	}

	/**
	 * Moves queued task `id` to the back of the queue (behind other queued
	 * tasks), without crossing any task in its own lane that depends on it.
	 */
	async moveToBack(id: number): Promise<void> {
		const all = (await this.tasks.all()).map((task) => task.state);
		const task = all.find((each) => each.id === id);
		if (task?.stage !== "queued" || task.takenBy !== null) {
			return;
		}
		const order = queueOrder(all).filter((each) => each.id !== id);
		const last = order.at(-1);
		if (last === undefined) {
			return;
		}
		let target = last.position + 1;
		if (task.lane !== null) {
			const dependents = new Set<number>([id]);
			let added = true;
			while (added) {
				added = false;
				for (const other of all) {
					if (
						other.lane === task.lane &&
						!dependents.has(other.id) &&
						other.blockedBy.some((dep) => dependents.has(dep))
					) {
						dependents.add(other.id);
						added = true;
					}
				}
			}
			for (const other of all) {
				if (
					other.id !== id &&
					dependents.has(other.id) &&
					other.position < target
				) {
					target = other.position;
				}
			}
		}
		const dest = task.position < target ? target - 1 : target;
		if (dest > task.position) {
			await this.tasks.move(id, dest);
		}
	}
}
