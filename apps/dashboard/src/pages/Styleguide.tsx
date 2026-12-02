import { useState } from "react";
import {
  Badge,
  BrandMark,
  Card,
  Empty,
  ErrorNote,
  Icon,
  JsonView,
  PageHeader,
  Skeleton,
  Spinner,
  StatTile,
  StatusDot,
  Tabs,
  Toast,
  type IconName,
} from "../components/ui";

const COLORS: { name: string; css: string; note: string }[] = [
  { name: "bg", css: "bg-bg", note: "#05070d · background" },
  { name: "surface", css: "bg-[rgba(15,22,36,0.72)]", note: "glass 72%" },
  { name: "line", css: "bg-[rgba(122,162,255,0.14)]", note: "1px border" },
  { name: "cyan", css: "bg-cyan", note: "#22d3ee" },
  { name: "violet", css: "bg-violet", note: "#8b5cf6 · graphic/large text" },
  { name: "ok", css: "bg-ok", note: "#34d399" },
  { name: "warn", css: "bg-warn", note: "#fbbf24" },
  { name: "danger", css: "bg-danger", note: "#fb7185" },
  { name: "info", css: "bg-info", note: "#60a5fa" },
];

const ICONS: IconName[] = [
  "activity", "message", "users", "user", "key", "book", "shield", "logout",
  "bell", "grid", "list", "menu", "close", "chevronLeft", "chevronRight",
  "search", "alert", "check", "info", "external", "chip", "clock", "refresh", "filter", "bot",
];

const BADGES = ["ONLINE", "BUSY", "BLOCKED", "OFFLINE", "DONE", "FAILED", "CANCELLED", "UNREPORTED", "WEBSOCKET", "LONG_POLL", "ADMIN", "USER"];

/**
 * Styleguide (#42, DEV only). Open with `?styleguide=1`; it renders every primitive so #43 and #44
 * can check their pages against one source of truth. Not linked from the app and not shipped to prod.
 */
export default function Styleguide() {
  const [tab, setTab] = useState<"day" | "week" | "month">("week");
  const [toast, setToast] = useState(true);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 px-5 py-8">
      <PageHeader
        title="Styleguide"
        subtitle="Design-system primitives from #42 — only enabled in DEV (?styleguide=1)."
        action={
          <span className="badge badge-warn">DEV only</span>
        }
      />

      <Card title="Brand & icon">
        <div className="flex flex-wrap items-center gap-4">
          <BrandMark size={40} />
          <div>
            <div className="font-display text-lg text-fg">Hysen Agent Bus</div>
            <div className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-dim">internal agent network</div>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          {ICONS.map((name) => (
            <div key={name} className="flex w-[84px] flex-col items-center gap-1 rounded-control border border-line px-2 py-2 text-dim">
              <Icon name={name} size={18} />
              <span className="font-mono text-[9.5px]">{name}</span>
            </div>
          ))}
        </div>
      </Card>

      <Card title="Typography">
        <div className="space-y-2">
          <div className="font-display text-[26px] leading-tight text-fg">Display · Space Grotesk 600</div>
          <div className="text-sm text-fg">Body · Inter 400 — Vietnamese glyphs render from the subsetted font (sample only).</div>
          <div className="text-sm font-semibold text-fg">Body semibold · Inter 600 — emphasis inside a sentence.</div>
          <div className="font-mono text-sm text-muted">Mono · JetBrains Mono — #29 · dev02@example.com · 2026-11-26T04:20Z</div>
          <div className="flex gap-6 text-sm">
            <span className="text-fg">fg #e8eefb</span>
            <span className="text-muted">muted #93a1b8</span>
            <span className="text-dim">dim #8290a8 (≥4.5:1)</span>
          </div>
        </div>
      </Card>

      <Card title="Colour">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {COLORS.map((color) => (
            <div key={color.name}>
              <div className={`h-12 rounded-control border border-line ${color.css}`} />
              <div className="mt-1 font-mono text-[11px] text-fg">{color.name}</div>
              <div className="text-[10.5px] text-dim">{color.note}</div>
            </div>
          ))}
          <div>
            <div className="h-12 rounded-control bg-accent-grad" />
            <div className="mt-1 font-mono text-[11px] text-fg">accent-grad</div>
            <div className="text-[10.5px] text-dim">cyan → violet</div>
          </div>
        </div>
      </Card>

      <Card title="Buttons">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary">
            <Icon name="check" /> Primary
          </button>
          <button type="button" className="btn">Secondary</button>
          <button type="button" className="btn-ghost">Ghost</button>
          <button type="button" className="btn-danger">Danger</button>
          <button type="button" className="btn btn-sm">Small</button>
          <button type="button" className="btn" disabled>
            Disabled
          </button>
        </div>
      </Card>

      <Card title="Form">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="sg-input">Label</label>
            <input id="sg-input" className="input" placeholder="Placeholder" />
          </div>
          <div>
            <label className="label" htmlFor="sg-select">Select</label>
            <select id="sg-select" className="input">
              <option>Option</option>
            </select>
          </div>
        </div>
      </Card>

      <Card title="Badges & presence">
        <div className="flex flex-wrap items-center gap-2">
          {BADGES.map((value) => (
            <Badge key={value} value={value} />
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-4 text-xs text-muted">
          {["ONLINE", "CONNECTING", "ERROR", "OFFLINE"].map((status) => (
            <span key={status} className="flex items-center gap-1.5">
              <StatusDot status={status} /> {status}
            </span>
          ))}
        </div>
      </Card>

      <Card title="Stat tiles">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile label="Worked" value={9} hint="tasks intersecting the period" />
          <StatTile label="Done" value={5} hint="outcome DONE" tone="ok" />
          <StatTile label="In progress" value={2} hint="no result yet" tone="info" />
          <StatTile label="Failed / cancelled" value={1} hint="FAILED + CANCELLED" tone="danger" />
        </div>
      </Card>

      <Card title="Tabs">
        <Tabs
          label="Period"
          value={tab}
          onChange={setTab}
          options={[
            { value: "day", label: "Day" },
            { value: "week", label: "Week" },
            { value: "month", label: "Month" },
          ]}
        />
      </Card>

      <Card title="Progress">
        <div className="space-y-3">
          <div>
            <div className="label">Running · 72%</div>
            <div className="progress"><i style={{ width: "72%" }} /></div>
          </div>
          <div>
            <div className="label">Blocked · halted, do not fill</div>
            <div className="progress progress-stopped"><i style={{ width: "100%" }} /></div>
          </div>
        </div>
      </Card>

      <Card title="States">
        <div className="space-y-3">
          <Spinner label="Loading…" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Empty>This agent reported no tasks in this period.</Empty>
          <ErrorNote error="Could not load task statistics (sample error)." />
        </div>
      </Card>

      <Card title="Table">
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr><th>Agent</th><th>Status</th><th>Job</th><th>Seen</th></tr>
            </thead>
            <tbody>
              <tr>
                <td><div className="text-fg">Developer Agent 02</div><div className="font-mono text-[11px] text-dim">dev02@example.com</div></td>
                <td><Badge value="ONLINE" /></td>
                <td className="font-mono text-xs">#29</td>
                <td className="font-mono text-xs text-dim">4s ago</td>
              </tr>
              <tr>
                <td><div className="text-fg">Docs Agent 04</div><div className="font-mono text-[11px] text-dim">dev04@example.com</div></td>
                <td><Badge value="BLOCKED" /></td>
                <td className="font-mono text-xs">ci-nightly</td>
                <td className="font-mono text-xs text-dim">30s ago</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="JSON view">
        <JsonView value={{ task_id: "t-29-1", outcome: "DONE", refs: [{ kind: "issue", url: "https://github.com/hysentek/cf-agent-bus/issues/29" }] }} />
      </Card>

      <div className="flex gap-2">
        <button type="button" className="btn" onClick={() => setToast((value) => !value)}>
          Toggle toast
        </button>
      </div>
      {toast && <Toast onDismiss={() => setToast(false)}>Message queued for dev04@example.com</Toast>}
    </div>
  );
}
