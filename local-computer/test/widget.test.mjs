import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const panel = readFileSync(new URL("../web/app.tsx", import.meta.url), "utf8");
const shared = new URL("../../src/components/workspace/", import.meta.url);
const components = readdirSync(shared)
  .filter((name) => name.endsWith(".tsx"))
  .map((name) => readFileSync(new URL(name, shared), "utf8"));
const count = (source, pattern) => [...source.matchAll(pattern)].length;
// The JSX handler a call sits in is the last one opened before it.
const handlerAround = (source, call) =>
  source.slice(0, source.indexOf(call)).match(/\bon[A-Z]\w*=\{/g).at(-1);

test("the panel never pushes into the host model's context on its own", () => {
  for (const source of [panel, ...components])
    assert.doesNotMatch(source, /updateModelContext|sendFollowUpMessage/);
  assert.equal(count([panel, ...components].join("\n"), /\.sendMessage\(/g), 1);
  assert.equal(handlerAround(panel, ".sendMessage("), "onShare={");
});

test("an answer is shared with the host only from its own button", () => {
  const calls = components.filter((source) => /onShare!?\(/.test(source));
  assert.equal(calls.length, 1);
  assert.equal(count(calls[0], /onShare!?\(/g), 1);
  assert.equal(handlerAround(calls[0], calls[0].match(/onShare!?\(/)[0]), "onClick={");
});
