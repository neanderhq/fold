import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** The room at the upper and lower edge of the window in which the page scrolls. The bars at the top stay in view. */
const edge = { top: 200, bottom: 90, speed: 16 };

/** What follows the cursor: the card as it looks, cut when it is long. It is only a picture, so it has no ids and takes no focus. */
function pictureOf(card: HTMLElement) {
  const { width } = card.getBoundingClientRect(), copy = card.cloneNode(true) as HTMLElement;
  const typed = card.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>("textarea, input");
  copy.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>("textarea, input").forEach((field, index) => { field.value = typed[index].value; });
  [copy, ...copy.querySelectorAll("*")].forEach(item => { ["id", "name", "for", "data-block-id"].forEach(name => item.removeAttribute(name)); });
  copy.classList.add("fold-drag-picture");
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.style.width = `${width}px`;
  return copy;
}

/** For each handle, from the start: the browser decides at the first touch whether the page may scroll. While a card is carried, it may not. */
export function gripRef(handle: HTMLElement | null) {
  if (!handle) return;
  const still = (event: TouchEvent) => { if ("cardDrag" in document.documentElement.dataset && event.cancelable) event.preventDefault(); };
  handle.addEventListener("touchmove", still, { passive: false });
  return () => handle.removeEventListener("touchmove", still);
}

type Drag = { id: string; from: number; to: number; line: number };

/** Dragging a card by its handle with mouse, pen or finger. `onDrop` gets the place among all cards. */
export function useCardDrag(onDrop: (id: string, from: number, to: number) => void) {
  const list = useRef<HTMLDivElement>(null), stop = useRef<(() => void) | null>(null), drop = useRef(onDrop);
  drop.current = onDrop;
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const begin = useCallback((event: ReactPointerEvent<HTMLElement>, id: string) => {
    if (event.button !== 0 || !event.isPrimary || stop.current) return;
    const handle = event.currentTarget, card = handle.closest<HTMLElement>("[data-block-id]")!, touch = event.pointerType === "touch", pointer = event.pointerId;
    const start = { x: event.clientX, y: event.clientY }, at = { ...start };
    let picture: HTMLElement | null = null, grabbed = { x: 0, y: 0 }, frame = 0, target: Drag | null = null;
    const cards = () => [...list.current!.querySelectorAll<HTMLElement>("[data-block-id]")];

    function place() {
      if (!picture) return;
      picture.style.translate = `${at.x - grabbed.x}px ${at.y - grabbed.y}px`;
      const all = cards(), from = all.indexOf(card), others = all.filter(item => item !== card).map(item => item.getBoundingClientRect());
      if (from < 0) return finish(false);
      // A card makes way once the carried one covers half of it.
      const upper = at.y - grabbed.y, lower = upper + picture.offsetHeight;
      const to = others.filter((box, index) => box.top + box.height / 2 < (index < from ? upper : lower)).length;
      const above = others[to - 1], below = others[to], top = list.current!.getBoundingClientRect().top;
      const line = (above && below ? (above.bottom + below.top) / 2 : above ? above.bottom + 6 : below ? below.top - 6 : top) - top;
      if (target?.to !== to || target.line !== line) setDrag(target = { id, from, to, line });
    }
    function scroll() {
      const up = edge.top - at.y, down = at.y - (window.innerHeight - edge.bottom);
      const step = up > 0 ? -Math.min(1, up / edge.top) : down > 0 ? Math.min(1, down / edge.bottom) : 0;
      if (step) { window.scrollBy({ top: step * edge.speed, behavior: "instant" }); place(); }
      frame = requestAnimationFrame(scroll);
    }
    function lift() {
      const box = card.getBoundingClientRect();
      picture = pictureOf(card);
      // A grip low on a very long question still holds the part that is shown.
      grabbed = { x: start.x - box.left, y: Math.min(start.y - box.top, 220) };
      list.current!.append(picture);
      // Above everything, whatever the page around it does.
      if (picture.showPopover) { picture.popover = "manual"; picture.showPopover(); }
      document.documentElement.dataset.cardDrag = "";
      place();
      frame = requestAnimationFrame(scroll);
    }
    function move(next: PointerEvent) {
      if (next.pointerId !== pointer) return;
      at.x = next.clientX; at.y = next.clientY;
      if (picture) place();
      else if (Math.hypot(at.x - start.x, at.y - start.y) > (touch ? 8 : 4)) { if (touch) finish(false); else lift(); }
    }
    function finish(done: boolean) {
      clearTimeout(hold); cancelAnimationFrame(frame);
      ends.abort(); stop.current = null;
      delete document.documentElement.dataset.cardDrag;
      const gone = picture, place = target;
      picture = null;
      if (!gone) return;
      setDrag(null);
      if (done && place && place.from !== place.to) drop.current(id, place.from, place.to);
      if (calm()) { gone.remove(); return; }
      // It settles where the card now stands.
      requestAnimationFrame(() => {
        const box = card.getBoundingClientRect();
        const rest = gone.animate({ translate: `${box.left}px ${box.top}px`, opacity: 0 }, { duration: 180, easing: "ease-out", fill: "forwards" });
        rest.onfinish = rest.oncancel = () => gone.remove();
      });
    }
    const ends = new AbortController(), listen = { signal: ends.signal };
    // A finger holds the handle for a moment first, so scrolling the page still works from there.
    const hold = touch ? setTimeout(() => { navigator.vibrate?.(10); lift(); }, 220) : undefined;
    stop.current = () => finish(false);
    window.addEventListener("pointermove", move, listen);
    window.addEventListener("pointerup", next => { if (next.pointerId === pointer) finish(true); }, listen);
    window.addEventListener("pointercancel", next => { if (next.pointerId === pointer) finish(false); }, listen);
    window.addEventListener("blur", () => finish(false), listen);
    window.addEventListener("keydown", next => { if (next.key === "Escape" && picture) { next.preventDefault(); next.stopPropagation(); finish(false); } }, { ...listen, capture: true });
    handle.addEventListener("contextmenu", next => next.preventDefault(), listen);
  }, []);
  /** Something else took over, such as publishing. */
  const cancel = useCallback(() => stop.current?.(), []);
  return { list, drag, begin, cancel };
}
