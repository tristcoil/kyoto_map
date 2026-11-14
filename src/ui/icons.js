// One line-icon set for the whole interface: 24 px grid, 1.6 px round strokes, drawn in currentColor.
// Elements with data-icon="name" get the icon on start-up (hydrateIcons).

const S = (body, extra = '') => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${body}</svg>`;

export const ICON = {
  search: S('<circle cx="11" cy="11" r="6.25"/><path d="M15.6 15.6L20 20"/>'),
  info: S('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.2"/><path d="M12 7.7v.01" stroke-width="2.2"/>'),
  help: S('<circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.6a2.4 2.4 0 0 1 4.7.6c0 1.6-2.4 2.1-2.4 3.6"/><path d="M12 16.8v.01" stroke-width="2.2"/>'),
  sliders: S('<path d="M4 7.5h8.5M16.5 7.5H20M4 16.5h3.5M11.5 16.5H20"/><circle cx="14.5" cy="7.5" r="2"/><circle cx="9.5" cy="16.5" r="2"/>'),
  layers: S('<path d="M12 4.5l8 4.2-8 4.2-8-4.2z"/><path d="M4 12.6l8 4.2 8-4.2"/><path d="M4 16.4l8 4.2 8-4.2"/>'),
  close: S('<path d="M7 7l10 10M17 7L7 17"/>'),
  chev: S('<path d="M8 10.5l4 4 4-4"/>'),
  left: S('<path d="M14 6.5L8.5 12l5.5 5.5"/>'),
  right: S('<path d="M10 6.5l5.5 5.5-5.5 5.5"/>'),
  back: S('<path d="M19 12H5.5M10.5 7l-5 5 5 5"/>'),
  plus: S('<path d="M12 5.5v13M5.5 12h13"/>'),
  minus: S('<path d="M5.5 12h13"/>'),
  // the whole model: four corners of a frame
  frame: S('<path d="M4.5 9V6a1.5 1.5 0 0 1 1.5-1.5h3M15 4.5h3A1.5 1.5 0 0 1 19.5 6v3M19.5 15v3a1.5 1.5 0 0 1-1.5 1.5h-3M9 19.5H6A1.5 1.5 0 0 1 4.5 18v-3"/>'),
  sun: S('<circle cx="12" cy="12" r="3.8"/><path d="M12 3.5v1.8M12 18.7v1.8M3.5 12h1.8M18.7 12h1.8M6 6l1.3 1.3M16.7 16.7L18 18M6 18l1.3-1.3M16.7 7.3L18 6"/>'),
  sunset: S('<path d="M3.5 17h17M7 20.5h10"/><path d="M7.6 17a4.4 4.4 0 0 1 8.8 0"/><path d="M12 6.5v2.2M5.4 10.4l1.5 1.5M18.6 10.4l-1.5 1.5"/>'),
  moon: S('<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>'),
  clock: S('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 1.8"/>'),
  camera: S('<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2h5.6l1.5 2h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="12.8" r="3.3"/>'),
  download: S('<path d="M12 4.5v10M7.5 10.5l4.5 4.5 4.5-4.5M5 19.5h14"/>'),
  // tilt-shift: a sharp band between two soft ones
  lens: S('<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M3.5 10h17M3.5 14h17"/>'),
  tag: S('<path d="M4 12.6V5.5A1.5 1.5 0 0 1 5.5 4h7.1l7.4 7.4a1.5 1.5 0 0 1 0 2.1l-6.5 6.5a1.5 1.5 0 0 1-2.1 0z"/><circle cx="8.6" cy="8.6" r="1.3"/>'),
  train: S('<rect x="6" y="3.5" width="12" height="13.5" rx="3"/><path d="M6 10.5h12M9.2 20.5l1-3.5M14.8 20.5l-1-3.5"/><path d="M9 14h.01M15 14h.01" stroke-width="2.2"/>'),
  play: S('<path d="M8.5 6.2v11.6a.6.6 0 0 0 .9.5l9-5.8a.6.6 0 0 0 0-1l-9-5.8a.6.6 0 0 0-.9.5z" fill="currentColor"/>'),
  pause: S('<path d="M9 6.5v11M15 6.5v11" stroke-width="2.4"/>'),
  prev: S('<path d="M17.5 6.8v10.4l-7.5-5.2z" fill="currentColor"/><path d="M7 6.8v10.4" stroke-width="2"/>'),
  next: S('<path d="M6.5 6.8v10.4l7.5-5.2z" fill="currentColor"/><path d="M17 6.8v10.4" stroke-width="2"/>'),
  speaker: S('<path d="M4.5 9.6v4.8h3.4l4.3 3.5V6.1L7.9 9.6z" fill="currentColor" stroke-width="1.2"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.5 7.5 0 0 1 0 10.4"/>'),
  mouse: S('<rect x="7" y="3.5" width="10" height="17" rx="5"/><path d="M12 7v3"/>'),
  check: S('<path d="M5.5 12.5l4 4 9-9"/>'),
  external: S('<path d="M14 5h5v5M19 5l-8 8"/><path d="M17 13.5V18a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8.5A1.5 1.5 0 0 1 6 7h4.5"/>'),
  globe: S('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5s1.2-6.2 3.6-8.5z"/>'),
  book: S('<path d="M4.5 5.5A1.5 1.5 0 0 1 6 4h5.2v15.5H6a1.5 1.5 0 0 0-1.5 1.5zM19.5 5.5A1.5 1.5 0 0 0 18 4h-5.2v15.5H18a1.5 1.5 0 0 1 1.5 1.5z"/>'),
  live: S('<circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="7.5"/>'),
};

// the mark: one block of the white model, lit from the upper left
export const LOGO = `<svg class="logo-mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="var(--logo-bg, #1d1b18)"/><path d="M16 7.2l7.6 4.3-7.6 4.3-7.6-4.3z" fill="#fff"/><path d="M8.4 11.5l7.6 4.3v8.9l-7.6-4.3z" fill="#d9d4cb"/><path d="M23.6 11.5L16 15.8v8.9l7.6-4.3z" fill="#aaa298"/></svg>`;

export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (!el.querySelector(':scope > svg.ico')) el.insertAdjacentHTML('afterbegin', ICON[el.dataset.icon] || '');
  });
  root.querySelectorAll('[data-logo]').forEach((el) => {
    if (!el.querySelector(':scope > svg')) el.insertAdjacentHTML('afterbegin', LOGO);
  });
}
