import { expect, test } from "bun:test";
import { ChipFace } from "./attachment-chips";
import { render } from "./testing-library";

test("a marked-up image chip shows its dot", () => {
	const { queryByLabelText } = render(<ChipFace shelf="image" at={2} marked />);
	expect(queryByLabelText("marked up")).not.toBeNull();
});

test("a plain image chip shows no dot", () => {
	const { queryByLabelText } = render(<ChipFace shelf="image" at={2} />);
	expect(queryByLabelText("marked up")).toBeNull();
});
