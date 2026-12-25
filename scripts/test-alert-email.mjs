import assert from "node:assert/strict";
import test from "node:test";
import { alertEmail } from "../server/alert-email.ts";

test("alert markup escapes Unicode and HTML-like text including the action URL", () => {
  const html = alertEmail({
    subject: "Fold — 東京 <header>",
    instruction: "Review " + "détails ".repeat(35) + '<img src="x" onerror="alert(1)">',
    action: { label: "View <response>", url: 'https://fold.example/action?first=1&next="<test>"' },
    footer: "Your form’s settings & preferences",
  });
  assert.match(html, /Fold — 東京 &lt;header&gt;/);
  assert.match(html, /&lt;img src=&quot;x&quot; onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /href="https:\/\/fold\.example\/action\?first=1&amp;next=&quot;&lt;test&gt;&quot;"/);
  assert.match(html, />View &lt;response&gt;<\/a>/);
  assert.match(html, /Your form’s settings &amp; preferences/);
  assert.doesNotMatch(html, /<(?:img|script|header|response)\b/);
});

test("verification makes the code readable without links, tracking assets or inbox preview exposure", () => {
  const code = "12345678";
  const html = alertEmail({
    subject: "Verify your Neander Form Builder alert address",
    instruction: "Enter this code in your Neander Form Builder form’s alert settings.",
    action: { code },
    footer: "The code expires in 15 minutes.",
  });
  assert.match(html, new RegExp(">" + code + "</p>"));
  assert.equal(html.split(code).length, 2);
  assert.match(html, /display:none[^>]*>Enter this code in your Neander Form Builder form’s alert settings\.<\/div>/);
  assert.match(html, /The code expires in 15 minutes/);
  assert.doesNotMatch(html, /<(?:a|img|script|link)\b/);
});
