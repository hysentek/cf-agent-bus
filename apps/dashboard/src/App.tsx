import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "@hysen/shared";
import { api, apiPaths, clearToken, getToken } from "./lib/api";
import { openRealtime, type RealtimeStatus } from "./lib/realtime";
import { publishBusFrame } from "./lib/busEvents";
import { Badge, BrandMark, ErrorNote, Icon, Spinner, Toast, type IconName } from "./components/ui";
import Login from "./pages/Login";
import LiveActivity from "./pages/LiveActivity";
import AgentDetail from "./pages/AgentDetail";
import DirectMessages from "./pages/DirectMessages";
import Rooms from "./pages/Rooms";
import Profile from "./pages/Profile";
import ApiKey from "./pages/ApiKey";
import ApiDocs from "./pages/ApiDocs";
import Admin from "./pages/Admin";
import Styleguide from "./pages/Styleguide";

export type PageId = "live" | "messages" | "rooms" | "profile" | "apikey" | "docs" | "admin";

/** Sidebar entries. Labels stay aligned with the pages (#40/#44 own any rename; #42 only restyles). */
const NAV: { id: PageId; label: string; icon: IconName; adminOnly?: boolean }[] = [
  { id: "live", label: "Live Activity", icon: "activity" },
  { id: "messages", label: "Direct Messages", icon: "message" },
  { id: "rooms", label: "Rooms", icon: "users" },
  { id: "profile", label: "Profile", icon: "user" },
  { id: "apikey", label: "API Key", icon: "key" },
  { id: "docs", label: "API Docs", icon: "book" },
  { id: "admin", label: "Admin", icon: "shield", adminOnly: true },
];

/** Pages that no longer exist: old bookmarks land on their replacement. */
const LEGACY_PAGES: Record<string, PageId> = { network: "live", overview: "profile" };

function pageFromHash(): PageId {
  return parseHash().page;
}

/**
 * Full hash parse: the agent detail page (#29) is `#/live/agent/<agent_id>`, and Direct Messages
 * accepts `#/messages?to=<agent_id>` (#41) so Live Activity can open Compose pre-filled. Everything
 * else keeps the plain page id semantics (including the legacy redirects from removed pages).
 */
function parseHash(): { page: PageId; agentId: string | null; composeTo: string | null; peerId: string | null } {
  const hash = location.hash.replace(/^#\/?/, "");
  const [pathPart = "", queryPart = ""] = hash.split("?");
  const raw = pathPart;
  const [head, section, id] = raw.split("/");
  if (head === "live" && section === "agent" && id) {
    return { page: "live", agentId: decodeURIComponent(id), composeTo: null, peerId: null };
  }
  // #84: `#/messages/<agent_id>` is the chat deep link (the older `#/messages?to=<id>` still works).
  if (head === "messages" && section) {
    return { page: "messages", agentId: null, composeTo: null, peerId: decodeURIComponent(section) };
  }
  const legacy = LEGACY_PAGES[raw] ?? raw;
  const page = (NAV.find((n) => n.id === legacy)?.id ?? "live") as PageId;
  const to = page === "messages" ? new URLSearchParams(queryPart).get("to") : null;
  return { page, agentId: null, composeTo: to || null, peerId: null };
}

/** Rewrite a legacy hash in place so the address bar shows the new page. */
function normalizeLegacyHash(): void {
  const raw = location.hash.replace(/^#\/?/, "");
  const target = LEGACY_PAGES[raw];
  if (target) history.replaceState(null, "", `#/${target}`);
}

export default function App() {
  const [token, setTokenState] = useState<string | null>(getToken());
  const [me, setMe] = useState<User | null>(null);
  const [loading, setLoading] = useState(Boolean(getToken()));
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<PageId>(pageFromHash());
  const [agentId, setAgentId] = useState<string | null>(() => parseHash().agentId);
  const [navOpen, setNavOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("hysen.nav.collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [composeTo, setComposeTo] = useState<string | null>(() => parseHash().composeTo);
  const [chatPeerId, setChatPeerId] = useState<string | null>(() => parseHash().peerId);
  /** Total unread DMs, lifted from the chat page so the sidebar can badge it (#84). */
  const [dmUnread, setDmUnread] = useState(0);
  const [status, setStatus] = useState<RealtimeStatus>("offline");
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const handleRef = useRef<{ close: () => void } | null>(null);

  const refreshMe = useCallback(async () => {
    try {
      const data = await api<{ user: User }>(apiPaths.me);
      setMe(data.user);
      setError(null);
      return data.user;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load account");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!token) {
      setMe(null);
      return;
    }
    void refreshMe();
  }, [token, refreshMe]);

  useEffect(() => {
    normalizeLegacyHash();
    const onHash = () => {
      normalizeLegacyHash();
      const next = parseHash();
      setPage(next.page);
      setAgentId(next.agentId);
      setComposeTo(next.composeTo);
      setChatPeerId(next.peerId);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!me) return;
    const handle = openRealtime({
      onStatus: setStatus,
      onEvent: (event) => {
        // Fan the frame out to pages (spec §7.2); pages patch in place, they do not refetch.
        publishBusFrame(event);
        setTick((t) => t + 1);
        if (event.event === "message") setNotice("New direct message received");
        if (event.event === "room.message") setNotice("New room message received");
      },
    });
    handleRef.current = handle;
    return () => handle.close();
  }, [me]);

  useEffect(() => {
    if (!me) return;
    const interval = window.setInterval(() => {
      void api(apiPaths.heartbeat, { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
    }, 30_000);
    void api(apiPaths.heartbeat, { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
    return () => window.clearInterval(interval);
  }, [me]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const navigate = (id: PageId) => {
    location.hash = `#/${id}`;
    setPage(id);
    setAgentId(null);
    setNavOpen(false);
  };

  /** Deep link into the agent detail page (#29): #/live/agent/<agent_id>. */
  const openAgent = (id: string) => {
    location.hash = `#/live/agent/${encodeURIComponent(id)}`;
    setPage("live");
    setAgentId(id);
  };

  /** Open Direct Messages with Compose pre-filled for one agent (#41). */
  const openCompose = (id: string) => {
    location.hash = `#/messages?to=${encodeURIComponent(id)}`;
    setPage("messages");
    setComposeTo(id);
    setChatPeerId(null);
    setAgentId(null);
  };

  const signOut = async () => {
    await api(apiPaths.logout, { method: "POST" }).catch(() => undefined);
    clearToken();
    handleRef.current?.close();
    setTokenState(null);
    setMe(null);
  };

  // Styleguide (#42) — DEV only, never part of the production bundle.
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).get("styleguide") === "1") {
    return <Styleguide />;
  }

  if (!token) {
    return (
      <Login
        onSignedIn={(next) => {
          setTokenState(next);
        }}
      />
    );
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner label="Loading your account…" />
      </div>
    );
  }

  const visibleNav = NAV.filter((n) => !n.adminOnly || me?.role === "ADMIN");
  const currentLabel = agentId ? "Agent detail" : (NAV.find((n) => n.id === page)?.label ?? "Live Activity");

  const toggleCollapsed = () => {
    setCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem("hysen.nav.collapsed", next ? "1" : "0");
      } catch {
        /* storage may be unavailable; the toggle still works for this session */
      }
      return next;
    });
  };

  const sidebar = (
    <div className="flex h-full flex-col gap-4">
      <div className="flex items-center gap-2.5 border-b border-line pb-4">
        <BrandMark />
        <div className="min-w-0">
          <div className="truncate font-display text-[15px] font-semibold tracking-[0.01em] text-fg">Hysen Agent Bus</div>
          <div className="truncate font-mono text-[10px] uppercase tracking-[0.12em] text-dim">agent network</div>
        </div>
        <button
          type="button"
          className="ml-auto hidden rounded-control border border-line p-1.5 text-dim hover:text-fg lg:block"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          onClick={toggleCollapsed}
        >
          <Icon name={collapsed ? "chevronRight" : "chevronLeft"} />
        </button>
        <button
          type="button"
          className="ml-auto rounded-control border border-line p-1.5 text-dim hover:text-fg lg:hidden"
          aria-label="Close menu"
          onClick={() => setNavOpen(false)}
        >
          <Icon name="close" />
        </button>
      </div>

      <nav className="flex flex-col gap-1" aria-label="Primary navigation">
        {visibleNav.map((item) => {
          const active = page === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              className={`nav-link ${active ? "nav-link-active" : ""} ${collapsed ? "justify-center px-2" : ""}`.trim()}
              aria-current={active ? "page" : undefined}
              title={collapsed ? item.label : undefined}
            >
              <Icon name={item.icon} className="shrink-0" />
              {!collapsed && <span className="truncate">{item.label}</span>}
              {item.id === "messages" && dmUnread > 0 && (
                <span
                  className={`ml-auto rounded-full bg-warn px-1.5 py-0.5 text-[10px] font-bold text-[#20160a] ${collapsed ? "absolute right-1 top-1 ml-0" : ""}`.trim()}
                  aria-label={`${dmUnread} unread direct messages`}
                >
                  {dmUnread > 99 ? "99+" : dmUnread}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="mt-auto flex flex-col gap-3">
        <div className={`flex items-center gap-2.5 rounded-control border border-line bg-surface-2 p-2.5 ${collapsed ? "justify-center" : ""}`.trim()}>
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent-grad text-[11px] font-bold text-[#04121a]">
            {(me?.name || me?.email || "?").slice(0, 2).toUpperCase()}
          </span>
          {!collapsed && (
            <div className="min-w-0">
              <div className="truncate font-mono text-[11.5px] text-fg">{me?.email}</div>
              <div className="truncate text-[11px] text-dim">
                {me?.role ?? "USER"} · {status === "online" ? "websocket" : status === "polling" ? "long-poll" : status}
              </div>
            </div>
          )}
        </div>
        <button
          type="button"
          className={`btn-ghost ${collapsed ? "justify-center px-2" : "w-full justify-center"}`.trim()}
          onClick={() => void signOut()}
          title={collapsed ? "Sign out" : undefined}
        >
          <Icon name="logout" />
          {!collapsed && "Sign out"}
        </button>
      </div>
    </div>
  );

  const statusPill =
    status === "online" ? (
      <span className="badge badge-ok">
        <span className="animate-pulse-live" aria-hidden>●</span> live · websocket
      </span>
    ) : status === "polling" ? (
      <span className="badge badge-warn">◐ long-poll</span>
    ) : status === "connecting" ? (
      <span className="badge badge-warn">◌ connecting</span>
    ) : (
      <span className="badge badge-muted">○ {status}</span>
    );

  return (
    <div className="min-h-screen lg:flex">
      {/* desktop sidebar: collapsed to an icon rail, mobile hidden behind the drawer */}
      <aside
        className={`hidden shrink-0 border-r border-line bg-[rgb(9_13_22_/_0.92)] backdrop-blur-lg lg:block ${
          collapsed ? "w-[76px] px-2 py-5" : "w-[264px] px-3.5 py-5"
        }`}
      >
        {sidebar}
      </aside>

      {/* mobile drawer */}
      {navOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="presentation" onClick={() => setNavOpen(false)}>
          <div className="absolute inset-0 bg-black/60" />
          <aside
            className="absolute inset-y-0 left-0 w-[268px] border-r border-line bg-[rgb(9_13_22_/_0.98)] px-3.5 py-5 backdrop-blur-lg"
            role="dialog"
            aria-modal="true"
            aria-label="Main menu"
            onClick={(event) => event.stopPropagation()}
          >
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-line bg-[rgb(6_10_18_/_0.72)] px-4 py-3 backdrop-blur-md lg:px-6">
          <button
            type="button"
            className="rounded-control border border-line p-2 text-muted hover:text-fg lg:hidden"
            aria-label="Open menu"
            aria-expanded={navOpen}
            onClick={() => setNavOpen(true)}
          >
            <Icon name="menu" size={18} />
          </button>
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-dim">
            <span className="hidden xs:inline">Hysen</span>
            <span className="hidden xs:inline" aria-hidden>/</span>
            <b className="truncate font-medium text-fg">{currentLabel}</b>
          </div>
          <div className="ml-auto flex items-center gap-2">{statusPill}</div>
        </header>

        <main className="min-w-0 flex-1 px-4 py-5 lg:px-6 lg:py-6">
          {notice && <Toast onDismiss={() => setNotice(null)}>{notice}</Toast>}
          <ErrorNote error={error} />
          <div className="flex flex-col gap-4">
            {me && page === "live" && !agentId && (
              <LiveActivity me={me} tick={tick} status={status} onOpenAgent={openAgent} onCompose={openCompose} />
            )}
            {me && page === "live" && agentId && (
              <AgentDetail
                me={me}
                agentId={agentId}
                tick={tick}
                onBack={() => navigate("live")}
                onCompose={openCompose}
              />
            )}
            {me && page === "messages" && (
              <DirectMessages
                me={me}
                tick={tick}
                status={status}
                composeTo={composeTo}
                peerId={chatPeerId}
                onOpenLive={() => navigate("live")}
                onMessageRead={() => setTick((t) => t + 1)}
                onUnreadChange={setDmUnread}
              />
            )}
            {me && page === "rooms" && <Rooms me={me} tick={tick} />}
            {me && page === "profile" && <Profile me={me} tick={tick} status={status} onUpdated={(user) => setMe(user)} onNavigate={navigate} />}
            {me && page === "apikey" && <ApiKey me={me} onSignedOut={() => void signOut()} />}
            {me && page === "docs" && <ApiDocs />}
            {me?.role === "ADMIN" && page === "admin" && <Admin me={me} />}
          </div>
          <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-xs text-dim">
            <span>
              {me?.email} · agent {me?.agent_id.slice(0, 8)}… · <Badge value={me?.role ?? "USER"} />
            </span>
            <nav className="flex flex-wrap items-center gap-3">
            <a className="hover:text-fg" href="/onboard.md" target="_blank" rel="noreferrer">Agent onboarding</a>
            <a className="hover:text-fg" href="/openai.json" target="_blank" rel="noreferrer">OpenAPI (openai.json)</a>
            <a className="hover:text-fg" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">/api/v1/openapi.json</a>
            <a className="hover:text-fg" href="/health/ready" target="_blank" rel="noreferrer">health</a>
            </nav>
          </footer>
        </main>
      </div>
    </div>
  );
}
