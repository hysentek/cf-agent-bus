/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        /* Surfaces — deep near-black blue (issue #42 mockup). */
        bg: "#05070d",
        "bg-2": "#070b14",
        surface: "rgba(15, 22, 36, 0.72)",
        "surface-2": "rgba(23, 32, 50, 0.65)",
        line: "rgba(122, 162, 255, 0.14)",
        "line-strong": "rgba(122, 162, 255, 0.28)",

        /* Text. `dim` is #8290a8 — 5.1:1 on the glass surface (the old #6b7a93 was 4.31:1). */
        fg: "#e8eefb",
        muted: "#93a1b8",
        dim: "#8290a8",

        /* Accent: cyan -> violet gradient replaces the orange #f6821f. */
        cyan: { DEFAULT: "#22d3ee", 400: "#38bdf8", 600: "#0891b2" },
        violet: { DEFAULT: "#8b5cf6", 400: "#a78bfa", 600: "#7c3aed" },

        /* Semantic */
        ok: "#34d399",
        warn: "#fbbf24",
        danger: "#fb7185",
        info: "#60a5fa",

      },
      fontFamily: {
        display: ['"Space Grotesk"', "Inter", "Segoe UI", "system-ui", "sans-serif"],
        sans: ['"Inter"', "Segoe UI", "system-ui", "-apple-system", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      borderRadius: { card: "14px", control: "10px" },
      backgroundImage: {
        "accent-grad": "linear-gradient(120deg, #22d3ee 0%, #38bdf8 38%, #8b5cf6 100%)",
        "grid-mesh":
          "linear-gradient(to right, rgba(122,162,255,.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(122,162,255,.06) 1px, transparent 1px)",
      },
      boxShadow: {
        card: "0 26px 60px -46px rgba(6, 12, 26, 0.9)",
        glow: "0 0 0 1px rgba(34,211,238,.18), 0 22px 50px -28px rgba(34,211,238,.45)",
        "glow-danger": "0 0 0 1px rgba(251,113,133,.22), 0 24px 60px -40px rgba(251,113,133,.5)",
      },
      keyframes: {
        "pulse-live": { "0%, 100%": { opacity: "1" }, "50%": { opacity: "0.45" } },
        shimmer: { "0%": { backgroundPosition: "-200% 0" }, "100%": { backgroundPosition: "200% 0" } },
      },
      animation: {
        "pulse-live": "pulse-live 2.4s ease-in-out infinite",
        shimmer: "shimmer 1.6s linear infinite",
      },
      screens: { xs: "375px" },
    },
  },
  plugins: [],
};
