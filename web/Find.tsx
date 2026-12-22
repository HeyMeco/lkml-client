import { useEffect, useRef, useState } from "react";

const BLOCK = "p,pre,td,li,h1,h2,h3,div,header,summary,button";

/** Matches in the reading pane, including ones that run across highlighted spans of one line. */
function search(text: string): Range[] {
  const root = document.querySelector("main");
  if (!root || !text) return [];
  const nodes: { node: Node; at: number }[] = [];
  let all = "";
  let last: Element | null = null;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    const block = node.parentElement!.closest(BLOCK);
    if (block !== last) all += "\n";
    last = block;
    nodes.push({ node, at: all.length });
    all += node.nodeValue ?? "";
  }
  const found: Range[] = [];
  let i = 0;
  const locate = (at: number): [Node, number] => {
    while (i + 1 < nodes.length && nodes[i + 1].at <= at) i++;
    return [nodes[i].node, at - nodes[i].at];
  };
  for (const m of all.matchAll(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"))) {
    const range = document.createRange();
    range.setStart(...locate(m.index));
    const [node, end] = locate(m.index + m[0].length - 1);
    range.setEnd(node, end + 1);
    if (range.startContainer.parentElement?.checkVisibility()) found.push(range);
    if (found.length === 5000) break;
  }
  return found;
}

function reveal(range: Range): void {
  const box = range.getBoundingClientRect();
  for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el);
    const view = el.getBoundingClientRect();
    if (/auto|scroll/.test(overflowX) && (box.left < view.left || box.right > view.right)) el.scrollBy({ left: box.left - view.left - view.width / 2 });
    if (/auto|scroll/.test(overflowY) && el.scrollHeight > el.clientHeight) {
      if (box.top < view.top + 40 || box.bottom > view.bottom - 40) el.scrollBy({ top: box.top - view.top - view.height / 2 });
      return;
    }
  }
}

/** Find in page. Browsers have their own; the desktop app does not. */
export function Find() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [at, setAt] = useState({ index: 0, total: 0 });
  const input = useRef<HTMLInputElement>(null);

  const show = (q: string, index: number) => {
    const found = search(q);
    const now = found.length ? (index + found.length) % found.length : 0;
    const every = new Highlight();
    for (const r of found) every.add(r);
    CSS.highlights.set("find", every);
    CSS.highlights.set("find-now", new Highlight(...found.slice(now, now + 1)));
    if (found[now]) reveal(found[now]);
    setAt({ index: now, total: found.length });
  };
  const close = () => {
    CSS.highlights.clear();
    setOpen(false);
  };
  useEffect(() => {
    const on = (e: Event) => {
      const { type } = (e as CustomEvent<{ type: string }>).detail;
      if (type === "find") {
        setOpen(true);
        if (text) show(text, at.index);
        requestAnimationFrame(() => input.current?.select());
      } else if (open && type === "find-next") show(text, at.index + 1);
      else if (open && type === "find-previous") show(text, at.index - 1);
    };
    addEventListener("desktop", on);
    return () => removeEventListener("desktop", on);
  });
  // Registered once: a listener replaced while the event is being delivered would miss it.
  useEffect(() => {
    addEventListener("hashchange", close);
    return () => removeEventListener("hashchange", close);
  }, []);

  if (!open) return null;
  return (
    <form
      className="find"
      role="search"
      onSubmit={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
        else if (e.key === "Enter") {
          e.preventDefault();
          show(text, at.index + (e.shiftKey ? -1 : 1));
        }
      }}
    >
      <input ref={input} autoFocus aria-label="Find in page" placeholder="Find" value={text} onChange={(e) => (setText(e.target.value), show(e.target.value, 0))} />
      <span className="muted" role="status">{text ? (at.total ? `${at.index + 1} of ${at.total}` : "No matches") : ""}</span>
      <button type="button" onClick={close}>Done</button>
    </form>
  );
}
