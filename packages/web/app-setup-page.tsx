import type { SetupProgress } from "@splates/server/setup";
import { type JSX, useState } from "react";
import { HeldJourneys } from "./held-journeys";
import type { SetupOpen } from "./page-address";
import { SetupPage } from "./setup-page";
import { SetupContext } from "./setup-state";

/**
 * The Setup page as the app wires it, the address held in state and the
 * journeys held beside it, for a test that reads `progress` as it settles.
 */
export function AppSetupPage({
	progress,
	settle,
}: {
	progress: SetupProgress;
	settle: (fresh: SetupProgress) => void;
}): JSX.Element {
	const [held] = useState(() => new HeldJourneys());
	const [open, setOpen] = useState<SetupOpen>({ area: null, step: null });
	return (
		<SetupContext
			value={{
				progress,
				cached: null,
				reading: false,
				error: null,
				refresh: () => {},
				settle,
				held,
			}}
		>
			<SetupPage
				feed={null}
				onOpen={() => {}}
				todos={[]}
				open={open}
				onSetup={(area, step = null) => setOpen({ area, step })}
				onWelcome={() => {}}
			/>
		</SetupContext>
	);
}
