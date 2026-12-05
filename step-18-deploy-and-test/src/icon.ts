/**
 * The Stockroom connector icon: stock boxes on two shelves. Kept as a string
 * so the Worker needs no asset binding or extra build step.
 */
export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="Stockroom">
  <rect width="128" height="128" rx="28" fill="#3B3FD8"/>
  <g transform="translate(0 14)" fill="#FFFFFF">
    <rect x="16" y="14" width="6" height="72" rx="3"/>
    <rect x="106" y="14" width="6" height="72" rx="3"/>
    <rect x="16" y="46" width="96" height="6" rx="3"/>
    <rect x="16" y="80" width="96" height="6" rx="3"/>
    <rect x="28" y="26" width="24" height="20" rx="3"/>
    <rect x="58" y="32" width="18" height="14" rx="3" fill="#FFB020"/>
    <rect x="82" y="24" width="18" height="22" rx="3"/>
    <rect x="28" y="58" width="18" height="22" rx="3"/>
    <rect x="52" y="64" width="30" height="16" rx="3"/>
    <rect x="88" y="68" width="14" height="12" rx="3"/>
  </g>
</svg>`;

/** The same SVG as a data: URI, so clients can show it without fetching a URL. */
export const ICON_DATA_URI = `data:image/svg+xml;base64,${btoa(ICON_SVG)}`;
