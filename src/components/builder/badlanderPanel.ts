export type PageScrollSnapshot = {
  bodyOverflow: string;
  htmlOverflow: string;
  scrollX: number;
  scrollY: number;
};

export type ScrollableDocument = {
  body: { style: { overflow: string } };
  documentElement: { style: { overflow: string } };
};

export type ScrollView = {
  scrollX: number;
  scrollY: number;
  scrollTo: (x: number, y: number) => void;
};

/** The chat panel stays non-modal, so opening it does not lock page scroll. */
export const PANEL_LOCKS_PAGE_SCROLL = false;

export function isEscapeKey(key: string): boolean {
  return key === "Escape";
}

export function focusControl(node: HTMLElement | null) {
  node?.focus({ preventScroll: true });
}

export function readPageScroll(doc: ScrollableDocument, view: ScrollView): PageScrollSnapshot {
  return {
    bodyOverflow: doc.body.style.overflow,
    htmlOverflow: doc.documentElement.style.overflow,
    scrollX: view.scrollX,
    scrollY: view.scrollY,
  };
}

/**
 * If the panel locked page scroll, write the captured overflow back and return
 * the scroll position only when it moved. Otherwise leave the page alone so a
 * close cannot clear someone else's lock or jump the reader.
 */
export function restorePageScroll(
  before: PageScrollSnapshot,
  doc: ScrollableDocument,
  view: ScrollView,
  locked: boolean,
): void {
  if (!locked) return;
  doc.body.style.overflow = before.bodyOverflow;
  doc.documentElement.style.overflow = before.htmlOverflow;
  if (view.scrollX === before.scrollX && view.scrollY === before.scrollY) return;
  view.scrollTo(before.scrollX, before.scrollY);
}
