import assert from "node:assert/strict";
import { test } from "node:test";
import { copyRange, editLines, insertBlock, joinBody, selectsQuote, splitBody, trimToSelection, visible, wrapTyped } from "../shared/editor.ts";
import { History } from "../shared/undo.ts";

/** Edits like a text box would. "|" marks the caret, "[" and "]" a selection, in the visible text. */
function type(body: string, shown: string, text: string): string {
  const start = shown.search(/[|[]/);
  const end = shown.includes("[") ? shown.indexOf("]") - 1 : start;
  const lines = splitBody(body);
  assert.equal(visible(lines), shown.replace(/[|[\]]/g, ""));
  const old = visible(lines);
  const r = editLines(lines, old.slice(0, start) + text + old.slice(end), start + text.length);
  const out = visible(r.lines);
  assert.deepEqual(splitBody(joinBody(r.lines)), r.lines);
  return `${joinBody(r.lines)}  @${out.slice(0, r.caret).split("\n").length}:${r.caret - out.lastIndexOf("\n", r.caret - 1) - 1}`;
}

test("quote marks leave the text and come back exactly", () => {
  const body = "On x, A wrote:\n> \tif (a)\n>> old\n> > older\n>\n>  ctx\n>x\n >y\n\nmine -> ok\n-- \nme\n";
  assert.equal(joinBody(splitBody(body)), body);
  assert.equal(visible(splitBody(body)), "On x, A wrote:\n\tif (a)\nold\nolder\n\n ctx\nx\ny\n\nmine -> ok\n-- \nme\n");
});

test("enter after a quote starts your own line", () => {
  assert.equal(type("> a\n> b", "a|\nb", "\n"), "> a\n\n> b  @2:0");
  assert.equal(type("> a\n> b", "a\n|b", "\n"), "> a\n\n> b  @3:0");
  assert.equal(type("> one two", "one| two", "\n"), "> one\n>  two  @2:0");
  assert.equal(type(">\n> b", "|\nb", "\n"), ">\n\n> b  @2:0");
  assert.equal(type("> a\n\n> b", "a\n|\nb", "hi"), "> a\nhi\n> b  @2:2");
});

test("deleting keeps the right lines quoted", () => {
  assert.equal(type("> a\n\n> b", "a[\n]\nb", ""), "> a\n> b  @1:1");
  assert.equal(type("\n> b", "[\n]b", ""), "> b  @1:0");
  assert.equal(type("> a\n> b\nme", "[a\nb\n]me", ""), "me  @1:0");
  assert.equal(type("> a\n> b\n> c", "a\n[b\nc]", "x"), "> a\nx  @2:1");
  assert.equal(type("> a", "[a]", ""), ">  @1:0");
  assert.equal(type(">", "|", "a"), "> a  @1:1");
});

test("typed and pasted marks move to the gutter", () => {
  assert.equal(type("", "|", ">"), ">  @1:0");
  assert.equal(type(">", "|", " "), ">   @1:0");
  assert.equal(type("x\n foo", "x\n| foo", ">"), "x\n> foo  @2:0");
  assert.equal(type("me\n", "me\n|", "> a\n> b\nc"), "me\n> a\n> b\nc  @4:1");
  assert.equal(type("> q", "|q", "a\nb\n"), "a\nb\n> q  @3:0");
});

test("copy keeps quote marks across lines", () => {
  const lines = splitBody("> ab\n> cd\nme");
  assert.equal(copyRange(lines, 0, 5), "> ab\n> cd");
  assert.equal(copyRange(lines, 1, 6), "b\n> cd\n");
  assert.equal(copyRange(lines, 0, 2), null);
  assert.equal(copyRange(splitBody("a\nb"), 0, 3), null);
});

test("trimming keeps only the selected part of a quote", () => {
  const trim = (body: string, start: number, end: number) => {
    const r = trimToSelection(splitBody(body), start, end);
    return `${joinBody(r.lines)}  @${r.caret}`;
  };
  assert.equal(trim("A wrote:\n> a\n> b\n> c\n> d\n\n\n-- \nMe", 11, 14), "A wrote:\n> b\n> c\n\n\n-- \nMe  @14");
  assert.equal(trim("> a\n> b\n> c", 2, 4), "> b  @1");
  assert.equal(trim("> long\n> b", 1, 2), "> long  @4");
  assert.equal(trim("> a\n> b\nok\n> c\n> d\n> e", 9, 10), "> a\n> b\nok\n> d  @8");
  assert.equal(trim("> a\n> b\nok\n> c\n> d", 2, 8), "> b\nok\n> c  @6");
  assert.equal(selectsQuote(splitBody("me\n> a"), 0, 3), false);
  assert.equal(selectsQuote(splitBody("me\n> a"), 0, 4), true);
  assert.equal(selectsQuote(splitBody("> a"), 1, 1), false);
});

test("inserted text goes below a quoted line, not into it", () => {
  assert.deepEqual(insertBlock("> abc\n> d", 1, "Tag\n"), { body: "> abc\n\nTag\n\n> d", caret: 9 });
  assert.deepEqual(insertBlock("> abc\n> d", 4, "> q\n\n"), { body: "> abc\n\n> q\n\n> d", caret: 8 });
});

test("undo groups typing and redo ends at a new change", () => {
  const h = new History<string>();
  h.record("", "type", 0);
  h.record("a", "type", 100);
  h.record("ab", null, 200);
  assert.equal(h.undo("AB"), "ab");
  assert.equal(h.undo("ab"), "");
  assert.equal(h.undo(""), null);
  assert.equal(h.redo(""), "ab");
  h.record("ab", "type", 300);
  assert.equal(h.canRedo, false);
  assert.equal(h.undo("abc"), "ab");
});

/** Types into a body at the end of the given line, one key at a time, wrapping at 20 columns. */
function keys(body: string, row: number, text: string, col?: number): string {
  let lines = splitBody(body);
  let caret = visible(lines.slice(0, row + 1)).length - (col === undefined ? 0 : lines[row].text.length - col);
  for (const ch of text) {
    const old = visible(lines);
    const r = editLines(lines, old.slice(0, caret) + ch + old.slice(caret), caret + 1);
    ({ lines, caret } = wrapTyped(lines, r.lines, r.caret, 20));
  }
  const all = visible(lines);
  return joinBody(splitBody(`${all.slice(0, caret)}|${all.slice(caret)}`).map((l, i) => ({ mark: lines[i].mark, text: l.text })));
}

test("typing wraps your own text at the limit", () => {
  assert.equal(keys("", 0, "one two three four five six seven eight nine"), "one two three four\nfive six seven eight\nnine|");
  assert.equal(keys("", 0, "aaaaaaaaaaaaaaaaaaaa b"), "aaaaaaaaaaaaaaaaaaaa\nb|");
  assert.equal(keys("", 0, "aaaaaaaaaaaaaaaaaaaa "), "aaaaaaaaaaaaaaaaaaaa |");
  assert.equal(keys("> q\n\n\n-- \nMe", 2, "one two three four five"), "> q\n\none two three four\nfive|\n-- \nMe");
  assert.equal(keys("", 0, "- one two three four five six seven"), "- one two three four\n  five six seven|");
  assert.equal(keys("- one two three four\n  five six", 1, " seven eight nine"), "- one two three four\n  five six seven\n  eight nine|");
});

test("typing inside a paragraph pushes words to its next line", () => {
  assert.equal(keys("one two three four\nfive six\n\nend", 0, "new ", 4), "one new |two three\nfour five six\n\nend");
  assert.equal(keys("one two three four\n- item", 0, "new ", 4), "one new |two three\nfour\n- item");
});

test("wrapping leaves quotes, code, tags, links and long pasted lines alone", () => {
  for (const [body, row, text] of [
    ["> one two three four", 0, " five"], ["\tone two three four", 0, " five"], ["    one two three four", 0, " five"],
    ["Acked-by: A Developer", 0, " <a@example.org>"], ["https://lore.kernel.org/r/", 0, "abcdef"],
    ["one two three four five six", 0, " seven"], ["ok\n-- \none two three four", 2, " five"], ["+one two three four", 0, " five"],
  ] as const) assert.equal(keys(body, row, text).replace("|", ""), body + text);
  assert.equal(keys("https://lore.kernel.org/r/", 0, " and more"), "https://lore.kernel.org/r/\nand more|");
});
