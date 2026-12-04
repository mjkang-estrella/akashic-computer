import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { artifact } from "../../../test/catalogFixture";
import { CompareDrawer } from "./CompareDrawer";

const render = (...artifacts: ReturnType<typeof artifact>[]) => renderToStaticMarkup(createElement(CompareDrawer, {
  artifacts, rig: null, context: "native", onRemove: () => {}, onClear: () => {} }));
const plain = artifact("example/model-bf16");
describe("benchmark deltas in the compare drawer", () => {
  it("discloses populated deltas separately as unaligned evidence and omits the missing ones", () => {
    const markup = render(plain, { ...artifact("example/model-q4", "Q4_K_M"), deltas: { ...plain.deltas, mmlu: -1.2 } });
    const disclosure = markup.slice(markup.indexOf("<details"), markup.indexOf("</details>"));
    expect(disclosure).toContain("Unaligned benchmark evidence");
    expect(disclosure).toContain("MMLU-Pro");
    expect(disclosure).toContain("-1.2");
    expect(disclosure).not.toContain("IFEval");
    expect(markup.slice(markup.indexOf("<table"), markup.indexOf("</table>"))).not.toContain("-1.2");
  });
  it("says missing deltas are not zero scores instead of rendering them", () => {
    const markup = render(plain);
    expect(markup).toContain("Missing results are not zero scores");
    expect(markup).not.toContain("<details");
    expect(markup).not.toContain("n/a");
  });
});
