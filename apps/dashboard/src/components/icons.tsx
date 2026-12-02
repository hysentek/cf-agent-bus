import type { SVGProps } from "react";

/**
 * One SVG icon set for the whole dashboard (#42) — replaces the unicode glyphs.
 * Paths follow the lucide geometry (ISC/MIT) so the shapes stay familiar; inlined here instead of
 * adding a dependency, which keeps the bundle at a few KB.
 */
const PATHS = {
  activity: ["M3 12h4l2 5 4-12 2 7h6"],
  message: ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"],
  users: ["M17 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9.5 8a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7", "M22 21v-2a4 4 0 0 0-3-3.87"],
  user: ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8", "M4 21c0-4 3.6-6 8-6s8 2 8 6"],
  key: ["M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8", "M10.8 12.2 20 3", "M16 4l4 4"],
  book: ["M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z", "M9 7h7", "M9 11h5"],
  shield: ["M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z"],
  logout: ["M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4", "M16 17l5-5-5-5", "M21 12H9"],
  bell: ["M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8", "M10 20a2 2 0 0 0 4 0"],
  grid: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"],
  list: ["M4 6h16", "M4 12h16", "M4 18h16"],
  menu: ["M4 6h16", "M4 12h16", "M4 18h16"],
  close: ["M18 6 6 18", "M6 6l12 12"],
  chevronLeft: ["M15 18l-6-6 6-6"],
  chevronRight: ["M9 18l6-6-6-6"],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M21 21l-4.3-4.3"],
  alert: ["M12 9v4", "M12 17h.01", "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"],
  check: ["M20 6 9 17l-5-5"],
  info: ["M12 16v-4", "M12 8h.01", "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z"],
  external: ["M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6", "M15 3h6v6", "M10 14 21 3"],
  chip: ["M5 5h14v14H5z", "M9 9h6v6H9z", "M12 2v3", "M12 19v3", "M2 12h3", "M19 12h3", "M6.5 2v0.5", "M17.5 2v0.5"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3 2"],
  refresh: ["M21 12a9 9 0 1 1-3-6.7", "M21 3v6h-6"],
  filter: ["M3 6h18", "M6 12h12", "M10 18h4"],
  copy: ["M8 8h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z", "M15 8V5a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3"],
  terminal: ["M4 17l6-6-6-6", "M12 19h8"],
  database: ["M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3z", "M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6", "M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"],
  bot: ["M12 3v3", "M5 7h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z", "M9 12h.01", "M15 12h.01", "M9 16h6"],
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  size = 16,
  ...rest
}: { name: IconName; size?: number } & Omit<SVGProps<SVGSVGElement>, "name">) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** App mark used by the sidebar, the login screen and the favicon. */
export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <span
      className="grid place-items-center rounded-[11px] bg-accent-grad text-[#04121a] shadow-glow"
      style={{ width: size, height: size }}
    >
      <svg
        viewBox="0 0 24 24"
        width={Math.round(size * 0.53)}
        height={Math.round(size * 0.53)}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="4" y="4" width="16" height="16" rx="4" />
        <path d="M9 9h6v6H9z" />
        <path d="M15 3v2M9 3v2M15 19v2M9 19v2M3 15h2M3 9h2M19 15h2M19 9h2" />
      </svg>
    </span>
  );
}
