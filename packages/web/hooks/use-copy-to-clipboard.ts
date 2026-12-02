"use client";

import type { Resource } from "core/disposable";
import { Duration, SystemTimer } from "core/time";
import { useEffect, useRef, useState } from "react";

const systemTimer = new SystemTimer();

export type UseCopyToClipboardOptions = {
	copiedDuration?: number;
};

export const useCopyToClipboard = ({
	copiedDuration = 3000,
}: UseCopyToClipboardOptions = {}) => {
	const [isCopied, setIsCopied] = useState<boolean>(false);
	const copiedTimerRef = useRef<Resource | undefined>(undefined);
	const scopeGenerationRef = useRef(0);

	useEffect(
		() => () => {
			scopeGenerationRef.current += 1;
			if (copiedTimerRef.current === undefined) {
				return;
			}

			copiedTimerRef.current.dispose();
			copiedTimerRef.current = undefined;
			setIsCopied(false);
		},
		[],
	);

	const copyToClipboard = (value: string) => {
		if (!value || typeof navigator === "undefined" || !navigator.clipboard) {
			return;
		}

		const scopeGeneration = scopeGenerationRef.current;
		navigator.clipboard.writeText(value).then(
			() => {
				if (scopeGeneration !== scopeGenerationRef.current) {
					return;
				}

				if (copiedTimerRef.current !== undefined) {
					copiedTimerRef.current.dispose();
				}
				setIsCopied(true);
				copiedTimerRef.current = systemTimer.setTimeout(() => {
					copiedTimerRef.current = undefined;
					setIsCopied(false);
				}, Duration.ms(copiedDuration));
			},
			() => {},
		);
	};

	return { isCopied, copyToClipboard };
};
