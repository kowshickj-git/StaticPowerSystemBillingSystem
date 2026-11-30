/**
 * Splits each printed document into A4 pages.
 *
 * It runs inside the page being printed: the live preview calls it directly, and the
 * PDF maker sends its source code to a hidden window. It must therefore stay
 * self-contained and use nothing from outside the function.
 *
 * Layouts mark their parts like this:
 *   data-sheet   one document         data-flow    everything above the footer
 *   data-row     one item line        data-filler  stretches to fill the page
 *   data-foot    footer, every page   data-page    "Page 1 of 2"
 *   data-on      first | cont | last | notlast: which pages a part appears on
 */
export function paginate(doc: Document): number {
  let total = 0;
  const sources = Array.from(doc.querySelectorAll<HTMLElement>('[data-sheet]'));

  const toggle = (sheet: HTMLElement, first: boolean, last: boolean) => {
    for (const el of Array.from(sheet.querySelectorAll<HTMLElement>('[data-on]'))) {
      const on = el.getAttribute('data-on');
      const visible = on === 'first' ? first : on === 'cont' ? !first : on === 'last' ? last : !last;
      el.style.display = visible ? '' : 'none';
    }
  };
  /** Free height left on the page (negative when the content does not fit). */
  const room = (sheet: HTMLElement): number => {
    const flow = sheet.querySelector<HTMLElement>('[data-flow]')!;
    const foot = sheet.querySelector<HTMLElement>('[data-foot]');
    const style = doc.defaultView!.getComputedStyle(sheet);
    const inner = sheet.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - (foot ? foot.offsetHeight : 0);
    return inner - flow.getBoundingClientRect().height;
  };
  const fill = (sheet: HTMLElement) => {
    const filler = sheet.querySelector<HTMLElement>('[data-filler]');
    if (!filler) return;
    filler.style.height = '0px';
    const before = filler.getBoundingClientRect().height;
    const space = Math.floor(room(sheet)) - 1;
    if (space > 0) filler.style.height = `${before + space}px`;
  };

  for (const source of sources) {
    const rows = Array.from(source.querySelectorAll<HTMLElement>('[data-row]'));
    toggle(source, true, true);
    const filler = source.querySelector<HTMLElement>('[data-filler]');
    if (filler) filler.style.height = '0px';

    if (room(source) >= 0 || rows.length === 0) {
      fill(source);
      source.removeAttribute('data-sheet');
      total += 1;
      continue;
    }

    // Too long for one page: measure how much room rows have on each kind of page.
    const heights = rows.map((r) => r.getBoundingClientRect().height);
    const capacity = (first: boolean, last: boolean): number => {
      const probe = source.cloneNode(true) as HTMLElement;
      probe.querySelectorAll('[data-row]').forEach((r) => r.remove());
      toggle(probe, first, last);
      source.parentElement!.insertBefore(probe, source);
      const space = Math.floor(room(probe)) - 2;
      probe.remove();
      return space;
    };
    const firstPage = capacity(true, false);
    const middlePage = capacity(false, false);
    const lastPage = capacity(false, true);

    const pages: [number, number][] = [];
    let i = 0;
    for (;;) {
      const rest = heights.slice(i).reduce((a, b) => a + b, 0);
      if (pages.length > 0 && rest <= lastPage) {
        pages.push([i, rows.length]);
        break;
      }
      const limit = pages.length === 0 ? firstPage : middlePage;
      const start = i;
      let used = 0;
      while (i < rows.length && (i === start || used + heights[i] <= limit)) used += heights[i++];
      // Never leave the totals alone on a page: carry the last item over with them.
      if (i === rows.length && i - start > 1) i -= 1;
      pages.push([start, i]);
      if (i >= rows.length) {
        pages.push([rows.length, rows.length]);
        break;
      }
    }

    pages.forEach(([from, to], p) => {
      const sheet = source.cloneNode(true) as HTMLElement;
      sheet.removeAttribute('data-sheet');
      Array.from(sheet.querySelectorAll('[data-row]')).forEach((r, n) => { if (n < from || n >= to) r.remove(); });
      toggle(sheet, p === 0, p === pages.length - 1);
      sheet.querySelectorAll('[data-page]').forEach((el) => { el.textContent = `Page ${p + 1} of ${pages.length}`; });
      source.parentElement!.insertBefore(sheet, source);
      fill(sheet);
    });
    source.remove();
    total += pages.length;
  }
  return total;
}
