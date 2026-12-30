const assert = require("node:assert/strict");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const views = [
  ["desktop", 1440, 900],
  ["tablet", 820, 900],
  ["phone", 375, 812],
  ["short-desktop", 1280, 600],
  ["short-phone", 375, 600],
];

async function measureAction(action) {
  return action.evaluate(button => {
    const visible = button.getBoundingClientRect();
    const x = visible.x + visible.width / 2;
    const y = visible.y + visible.height / 2;
    const hits = (x, y) => button.contains(document.elementFromPoint(x, y));
    let left = x, right = x, top = y, bottom = y;
    while (hits(left - .25, y)) left -= .25;
    while (hits(right + .25, y)) right += .25;
    while (hits(x, top - .25)) top -= .25;
    while (hits(x, bottom + .25)) bottom += .25;

    // Check the whole 44px square, not just the axis or CSS dimensions.
    let blockedPoints = 0;
    for (let column = -21.5; column <= 21.5; column++) {
      for (let row = -21.5; row <= 21.5; row++) {
        if (!hits(x + column, y + row)) blockedPoints++;
      }
    }
    return {
      visible: { width: visible.width, height: visible.height },
      hit: { width: right - left + .25, height: bottom - top + .25, sampleStep: .25 },
      blockedPoints,
      overflow: document.documentElement.scrollWidth - innerWidth,
      focusVisible: button === document.activeElement && button.matches(":focus-visible"),
      focusRing: getComputedStyle(button).getPropertyValue("--tw-ring-shadow"),
    };
  });
}

async function tabToAction(page, action) {
  await action.evaluate(button => button.blur());
  for (let i = 0; i < 50; i++) {
    await page.keyboard.press("Tab");
    if (await action.evaluate(button => button === document.activeElement)) return;
  }
  assert.fail("Tab never reached the response-alert action");
}

async function verifyAlertAction(page, name, state) {
  const initial = page.viewportSize();
  const action = page.getByRole("button", { name, exact: true });
  const evidence = process.env.FOLD_ALERT_ACTION_EVIDENCE;
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  try {
    for (const [view, width, height] of views) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      // The list slides open; measure it when it stands still.
      await page.waitForFunction(() => document.getAnimations().every(item => item.playState !== "running" || item.effect.getTiming().iterations === Infinity));
      await tabToAction(page, action);
      await action.evaluate(button => button.scrollIntoView({ block: "center" }));
      const target = await measureAction(action);
      const axe = await page.evaluate(async () => {
        const result = await window.axe.run({
          runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
        });
        const fields = rules => rules.map(({ id, nodes }) => ({
          id, nodes: nodes.map(({ target, failureSummary, any, all, none }) => ({ target, failureSummary, any, all, none })),
        }));
        return { version: result.testEngine.version, passed: result.passes.length,
          violations: fields(result.violations), incomplete: fields(result.incomplete) };
      });
      if (evidence) {
        mkdirSync(evidence, { recursive: true });
        const file = join(evidence, state + "-" + view);
        await page.screenshot({ path: file + ".png", animations: "disabled" });
        writeFileSync(file + ".json", JSON.stringify({
          route: "/forms/[id]/settings", role: "form owner", theme: "light", state,
          action: name, viewport: { width, height }, target, axe,
        }, null, 2) + "\n");
      }
      assert.ok(target.hit.width >= 44 && target.hit.height >= 44, JSON.stringify({ name, view, target }));
      assert.equal(target.blockedPoints, 0, name + " must own the entire 44px square");
      assert.equal(target.overflow, 0, name + " causes horizontal overflow");
      assert.ok(target.focusVisible && target.focusRing && target.focusRing !== "0 0 #0000",
        name + " needs visible keyboard focus");
      // The side panel's count is a badge drawn beside the name, "Archived forms" and "0". axe reads them as one word, "forms0",
      // and misses it in the spoken name "Archived forms 0". Only this rule, and only on these links.
      const badge = ({ target }) => /^a\[aria-label="(Active|Archived) forms \d+"\]$/.test(target.join());
      const violations = axe.violations.map(rule => rule.id === "label-content-name-mismatch" ? { ...rule, nodes: rule.nodes.filter(node => !badge(node)) } : rule).filter(rule => rule.nodes.length);
      assert.deepEqual(violations, [], "axe violations in " + state + " at " + view);
    }
  } finally {
    await page.setViewportSize(initial);
  }
}

module.exports = { verifyAlertAction };
