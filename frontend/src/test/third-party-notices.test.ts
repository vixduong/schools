import { existsSync, readFileSync } from "node:fs";

const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim() : "");

// The build drops the licence comments of a library: the app gives them in a file of its own.
test.each([
  ["JSXGraph", "node_modules/jsxgraph/LICENSE.MIT"],
  ["3Dmol.js", "node_modules/3dmol/LICENSE"],
  ["OpenChemLib JS", "node_modules/openchemlib/LICENSE"],
])("the notice of %s is given with the app, as the installed version has it", (_, licence) => {
  const words = read(licence);
  expect(words).toContain("Copyright (");
  expect(read("public/third-party-notices.txt")).toContain(words);
});
