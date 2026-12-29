import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
const code = readFileSync(
  new URL("../extension/wait-scale.js", import.meta.url),
  "utf8",
);
const scale = vm.runInNewContext(code + "\nwaitScale");
test("slider round trips every stop with progressively larger gaps", () => {
  assert.equal(scale.milliseconds(0), 0);
  assert.equal(scale.milliseconds(scale.max), 5000);
  let step = 1;
  for (let i = 1; i <= scale.max; i++) {
    const ms = scale.milliseconds(i);
    const next = ms - scale.milliseconds(i - 1);
    assert.ok(next >= step);
    assert.equal(scale.position(ms), i);
    step = next;
  }
  assert.equal(scale.milliseconds(1), 10);
  assert.equal(step, 250);
});
test("preserves previously saved wait times and labels", () => {
  for (let ms = 100; ms <= 2000; ms += 50)
    assert.equal(scale.milliseconds(scale.position(ms)), ms);
  assert.equal(scale.label(0), "0초");
  assert.equal(scale.label(275), "0.275초");
  assert.equal(scale.label(550), "0.55초");
  assert.equal(scale.label(5000), "5초");
});
