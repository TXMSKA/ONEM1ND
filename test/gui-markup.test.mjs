import assert from "node:assert/strict";
import test from "node:test";
import { plainCaretFromSource, plainText, renderMarkup, sourceBoundary, tokenizeMarkup, validUtf16Boundary } from "../gui/app/markup.mjs";

test("Markdown, legacy, code, tables and literal HTML share reversible UTF-16 and newline offsets", () => {
  const source = "\r\n# Title\r\n\r\n<b>A😀</b> **bold** _italic_ ~~gone~~\r\n- One\r\n- Two\r\n> quote\r\n`<b>code</b>`\r\n\r\n\r\n";
  const visible = "\nTitle\n\nA😀 bold italic gone\nOne\nTwo\nquote\n<b>code</b>\n\n\n";
  assert.equal(plainText(source), visible);
  const tokens = tokenizeMarkup(source);
  for (let at = 0; at <= visible.length; at++) {
    if (!validUtf16Boundary(visible, at)) { assert.equal(sourceBoundary(source, at), null); continue; }
    for (const affinity of ["start", "end"]) {
      const boundary = sourceBoundary(source, at, affinity);
      assert.ok(validUtf16Boundary(source, boundary), `${at} ${affinity}`);
      assert.equal(plainCaretFromSource(tokens, boundary), at, `${at} ${affinity}`);
    }
  }
  const table = "| Left | Right |\r\n| --- | --- |\r\n| A\\|B | C |";
  assert.equal(plainText(table), "Left\tRight\nA|B\tC");
  assert.equal(plainText("```\r\n<b>literal</b>\r\n```"), "<b>literal</b>");
  const raw = '<script>alert(1)</script><img src=x onerror=run()> [X](javascript:run()) ![X](data:image/png;base64,x)';
  const rendered = renderMarkup(fakeDocument(), raw);
  assert.equal(textOf(rendered), raw);
  assert.equal(hasTag(rendered, "SCRIPT"), false); assert.equal(hasTag(rendered, "IMG"), false);
  const image = "![local](assets/11111111-1111-4111-8111-111111111111.png)";
  assert.equal(hasTag(renderMarkup(fakeDocument(), image), "IMG"), false);
  const assets = new Map([["assets/11111111-1111-4111-8111-111111111111.png", { url: "blob:verified" }]]);
  assert.equal(hasTag(renderMarkup(fakeDocument(), image, { assets }), "IMG"), true);
  assert.equal(hasTag(renderMarkup(fakeDocument(), "[site](https://example.test)"), "A"), true);
});

test("link recognition reads many open brackets in one pass and keeps the links beside them", () => {
  const adversarial = ["[".repeat(100000), "![".repeat(50000), `${"[".repeat(50000)}](${"x".repeat(50000)}`, `${"[".repeat(50000)}](${"x".repeat(50000)})`, "a [".repeat(33000)];
  const started = performance.now();
  for (const source of adversarial) assert.equal(plainText(source), source);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `Open brackets took ${Math.round(elapsed)} ms.`);
  const source = "[[ [x](https://a.test) [y](nope) ![i](assets/11111111-1111-4111-8111-111111111111.png)";
  assert.equal(plainText(source), "[ [x [y](nope) i");
  const opened = tokenizeMarkup(source).filter((token) => token.action === "open" && token.tag !== "p");
  assert.deepEqual(opened.map((token) => [token.tag, token.href ?? token.image, token.sourceStart, token.sourceEnd]),
    [["a", "https://a.test", 0, 1], ["span", "assets/11111111-1111-4111-8111-111111111111.png", 33, 35]]);
});

function fakeDocument() {
  const create = (tagName) => ({
    tagName,
    children: [],
    attributes: new Map(), listeners: new Map(),
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
    getAttribute(name) { return this.attributes.get(name) ?? null; },
    addEventListener(name, callback) { this.listeners.set(name, callback); },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  return {
    createDocumentFragment() { return create("#fragment"); },
    createElement(name) { return create(name.toUpperCase()); },
    createElementNS(_namespace, name) { return create(name.toUpperCase()); },
    createTextNode(text) { return { tagName: "#text", textContent: text, children: [], append() {} }; },
  };
}

function hasTag(node, name) {
  if (node.tagName === name) return true;
  return (node.children ?? []).some((child) => hasTag(child, name));
}

function textOf(node) {
  if (node.tagName === "#text") return node.textContent;
  return (node.children ?? []).map(textOf).join("");
}


// N6: in a chat an address written on its own is a link too, and every link opens outside the app.
test("a bare address becomes a link in a chat, without moving any offset", () => {
  const source = "See https://a.test/x_y_(z), then (https://b.test/q?a=1). Also <https://c.test>.\n`https://code.test` [named](https://d.test) not xhttps://e.test nor https://user.\n```\nhttps://pre.test\n```";
  const links = tokenizeMarkup(source, { autolink: true }).filter((token) => token.tag === "a" && token.action === "open").map((token) => token.href);
  assert.deepEqual(links, ["https://a.test/x_y_(z)", "https://b.test/q?a=1", "https://c.test", "https://d.test", "https://user"]);
  assert.equal(tokenizeMarkup(source).filter((token) => token.tag === "a").length, 2, "an editor keeps them as words");
  assert.equal(textOf(renderMarkup(fakeDocument(), source, { autolink: true })), plainText(source));
  const visible = plainText(source);
  const tokens = tokenizeMarkup(source, { autolink: true });
  assert.equal(tokens.filter((token) => token.type === "text").map((token) => token.text).join(""), visible);
});

test("a chat link opens outside the app, and only a safe address is one", () => {
  const drawn = renderMarkup(fakeDocument(), "[site](https://example.test) [bad](javascript:run()) https://plain.test", { autolink: true, external: true });
  const anchors = [];
  const walk = (node) => { if (node.tagName === "A") anchors.push(node); for (const child of node.children ?? []) walk(child); };
  walk(drawn);
  assert.deepEqual(anchors.map((node) => [node.getAttribute("href"), node.getAttribute("target"), node.getAttribute("rel")]),
    [["https://example.test", "_blank", "noopener noreferrer"], ["https://plain.test", "_blank", "noopener noreferrer"]]);
  assert.match(textOf(drawn), /\[bad\]\(javascript:run\(\)\)/);
});

test("the caller's own words are drawn by it outside code and links", () => {
  const seen = [];
  renderMarkup(fakeDocument(), "@Lead see `@Lead` and [@Lead](https://a.test) **@Lead**", { decorate: (value) => { seen.push(value); return []; } });
  assert.deepEqual(seen, ["@Lead see ", " and ", " ", "@Lead"]);
});
