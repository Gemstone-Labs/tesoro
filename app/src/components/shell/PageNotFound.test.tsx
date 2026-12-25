import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PageNotFound } from "./PageNotFound";

it("a missing page offers one way back, not two buttons with one name", () => {
  expect(renderToStaticMarkup(<PageNotFound />).match(/href="\/play"/g)).toHaveLength(1);
});
