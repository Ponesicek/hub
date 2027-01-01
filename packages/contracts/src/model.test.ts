import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { ProjectColor } from "./model.ts";

const isColor = Schema.is(ProjectColor);

it("takes the named colours and any #rrggbb, and nothing that could be more than a colour", () => {
  for (const color of ["coral", "#12ab9f", "#000000"]) expect(isColor(color), color).toBe(true);
  for (const color of ["teal", "", "#fff", "#12AB9F", "#12ab9f80", "#12ab9f;x:url(//a)", "#12ab9f\n", "red"]) {
    expect(isColor(color), color).toBe(false);
  }
});
