// A tiny drawn icon set (one 24x24 grid, one stroke weight) so the screens do not lean on emoji or text glyphs.
type P = { className?: string };
const Svg = ({ children, className = "icon" }: { children: React.ReactNode; className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {children}
  </svg>
);

export const SortIcon = ({ dir }: { dir: "asc" | "desc" | "none" }) => (
  <Svg className="icon sort">
    {dir === "asc" ? <path d="m6 15 6-6 6 6" /> : dir === "desc" ? <path d="m6 9 6 6 6-6" /> : <path d="m8 9 4-4 4 4M8 15l4 4 4-4" />}
  </Svg>
);
export const PlusIcon = (_: P) => (
  <Svg>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);
export const CloseIcon = (_: P) => (
  <Svg>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
);
export const CheckIcon = (_: P) => (
  <Svg>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Svg>
);
export const AlertIcon = (_: P) => (
  <Svg>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v5M12 16.5v.01" />
  </Svg>
);
export const DownIcon = (_: P) => (
  <Svg>
    <path d="m6 9 6 6 6-6" />
  </Svg>
);
