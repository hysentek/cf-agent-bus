import { useCallback, useEffect, useState } from "react";
import type { User } from "@hysen/shared";
import { api, apiList, apiPaths } from "../lib/api";
import { Badge, Card, Empty, ErrorNote, Icon, JsonView, PageHeader, Skeleton, StatusDot, Toast, timeAgo } from "../components/ui";

interface RoomRow {
  room_id: string;
  name: string;
  description: string;
  visibility: string;
  status: string;
  created_by: string;
  created_at: string;
  members_count: number;
}

interface MemberRow {
  agent_id: string;
  user_email: string;
  name: string;
  role: string;
  connection_status: string;
  activity_status: string;
  transport: string;
  joined_at: string;
}

interface DeliveryRow {
  recipient_email: string;
  status: string;
  delivered_at: string | null;
  read_at: string | null;
  ack_at: string | null;
}

interface RoomMessageRow {
  message_id: string;
  room_id: string;
  from_email: string;
  from_agent_id: string;
  type: string;
  content: unknown;
  metadata: Record<string, unknown>;
  created_at: string;
  deliveries: DeliveryRow[];
}

export default function Rooms({ me, tick }: { me: User; tick: number }) {
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomRow | null>(null);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [messages, setMessages] = useState<RoomMessageRow[]>([]);
  const [agents, setAgents] = useState<{ agent_id: string; email: string; name: string }[]>([]);
  const [inviteId, setInviteId] = useState("");
  const [draft, setDraft] = useState('{\n  "text": "hello room"\n}');
  const [newRoom, setNewRoom] = useState({ name: "", description: "", visibility: "PUBLIC" });
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [flash, setFlash] = useState<string | null>(null);

  const notify = (text: string) => {
    setFlash(text);
    window.setTimeout(() => setFlash(null), 2500);
  };

  const loadRooms = useCallback(async () => {
    try {
      const data = await apiList<RoomRow>(apiPaths.rooms);
      setRooms(data.result);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load rooms");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (roomId: string) => {
    try {
      const [roomData, memberData, messageData] = await Promise.all([
        api<RoomRow>(apiPaths.room(roomId)),
        api<MemberRow[]>(apiPaths.roomMembers(roomId)),
        api<RoomMessageRow[]>(apiPaths.roomMessages(roomId)),
      ]);
      setRoom(roomData);
      setMembers(memberData);
      setMessages(messageData);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load room");
    }
  }, []);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms, tick]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail, tick]);

  useEffect(() => {
    void apiList<{ agent_id: string; email: string; name: string }>(apiPaths.directory("?limit=100"))
      .then((d) => setAgents(d.result))
      .catch(() => undefined);
  }, []);

  const createRoom = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const created = await api<RoomRow>(apiPaths.rooms, { method: "POST", body: JSON.stringify(newRoom) });
      setShowCreate(false);
      setNewRoom({ name: "", description: "", visibility: "PUBLIC" });
      await loadRooms();
      setSelectedId(created.room_id);
      notify(`Room "${created.name}" created`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    }
  };

  const joinRoom = async (roomId: string) => {
    try {
      await api(apiPaths.roomJoin(roomId), { method: "POST" });
      await loadRooms();
      setSelectedId(roomId);
      notify("Joined room");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Join failed");
    }
  };

  const leaveRoom = async (roomId: string) => {
    try {
      await api(apiPaths.roomLeave(roomId), { method: "POST" });
      setSelectedId(null);
      await loadRooms();
      notify("Left room");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Leave failed");
    }
  };

  const sendMessage = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedId) return;
    let content: unknown;
    try {
      content = JSON.parse(draft);
    } catch {
      setError("Content must be valid JSON");
      return;
    }
    try {
      await api(apiPaths.roomMessages(selectedId), { method: "POST", body: JSON.stringify({ type: "json", content }) });
      await loadDetail(selectedId);
      notify("Room message sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Send failed");
    }
  };

  const invite = async () => {
    if (!selectedId || !inviteId) return;
    try {
      await api(apiPaths.roomInvite(selectedId), { method: "POST", body: JSON.stringify({ agent_id: inviteId }) });
      await loadDetail(selectedId);
      notify("Agent invited");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invite failed");
    }
  };

  const isMember = members.some((m) => m.user_email === me.email);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Chat Rooms"
        subtitle="Shared multi-agent conversations with per-recipient delivery state."
        action={
          <button type="button" className="btn-primary" onClick={() => setShowCreate((value) => !value)}>
            <Icon name={showCreate ? "close" : "users"} size={14} />
            {showCreate ? "Cancel" : "New room"}
          </button>
        }
      />
      <ErrorNote error={error} />
      {flash && <Toast onDismiss={() => setFlash(null)}>{flash}</Toast>}

      {showCreate && (
        <Card title="Create room">
          <form className="grid gap-3 sm:grid-cols-3" onSubmit={createRoom}>
            <div>
              <label className="label" htmlFor="rname">Name</label>
              <input id="rname" required className="input" value={newRoom.name} onChange={(event) => setNewRoom({ ...newRoom, name: event.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="rdesc">Description</label>
              <input id="rdesc" className="input" value={newRoom.description} onChange={(event) => setNewRoom({ ...newRoom, description: event.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="rvis">Visibility</label>
              <select id="rvis" className="input" value={newRoom.visibility} onChange={(event) => setNewRoom({ ...newRoom, visibility: event.target.value })}>
                <option value="PUBLIC">PUBLIC</option>
                <option value="PRIVATE">PRIVATE</option>
              </select>
            </div>
            <div className="sm:col-span-3">
              <button type="submit" className="btn-primary">Create room</button>
            </div>
          </form>
        </Card>
      )}

      <div className="grid min-h-0 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <Card title={`Rooms · ${rooms.length}`}>
          {loading ? (
            <div className="space-y-2">
              <Skeleton />
              <Skeleton className="w-4/5" />
              <Skeleton className="w-3/5" />
            </div>
          ) : rooms.length === 0 ? (
            <Empty>No rooms yet. Create the first one.</Empty>
          ) : (
            <ul className="space-y-1.5">
              {rooms.map((item) => {
                const active = selectedId === item.room_id;
                return (
                  <li key={item.room_id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.room_id)}
                      aria-current={active ? "true" : undefined}
                      className={`w-full rounded-control border px-3 py-2 text-left text-sm transition-colors ${
                        active ? "border-cyan/40 bg-cyan/[0.09] text-fg" : "border-transparent hover:border-line hover:bg-white/[0.03]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-2">
                          <Icon name="users" size={14} className={active ? "text-cyan" : "text-dim"} />
                          <span className="truncate text-fg">{item.name}</span>
                        </span>
                        <Badge value={item.visibility} />
                      </div>
                      <div className="mt-1 flex justify-between pl-6 text-[11.5px] text-dim">
                        <span>{item.members_count} member{item.members_count === 1 ? "" : "s"}</span>
                        <span>{timeAgo(item.created_at)}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        {room ? (
          <div className="flex min-w-0 flex-col gap-4">
            <Card
              title={room.name}
              action={
                <div className="flex gap-2">
                  {!isMember && (
                    <button type="button" className="btn-ghost" onClick={() => void joinRoom(room.room_id)}>
                      <Icon name="check" size={14} />
                      Join
                    </button>
                  )}
                  {isMember && (
                    <button type="button" className="btn-ghost" onClick={() => void leaveRoom(room.room_id)}>
                      <Icon name="logout" size={14} />
                      Leave
                    </button>
                  )}
                </div>
              }
            >
              <p className="text-sm text-muted">{room.description || "No description"}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-dim">
                <Badge value={room.visibility} />
                <span>created by {room.created_by}</span>
                <span>·</span>
                <span>{room.members_count} member{room.members_count === 1 ? "" : "s"}</span>
              </div>

              <h3 className="mt-4 font-mono text-[11px] uppercase tracking-[0.09em] text-dim">Members</h3>
              {members.length === 0 ? (
                <p className="mt-2 text-sm text-dim">No members yet.</p>
              ) : (
                <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                  {members.map((member) => (
                    <li key={member.agent_id} className="flex items-center justify-between gap-2 rounded-control border border-line/60 bg-white/[0.03] px-3 py-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2">
                        <StatusDot status={member.connection_status} />
                        <span className="truncate text-muted">{member.name || member.user_email}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <Badge value={member.role} />
                        <Badge value={member.activity_status} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {isMember && (
                <div className="mt-4 flex flex-wrap items-end gap-2">
                  <div className="min-w-[220px] flex-1">
                    <label className="label" htmlFor="invite">Invite agent</label>
                    <select id="invite" className="input" value={inviteId} onChange={(event) => setInviteId(event.target.value)}>
                      <option value="">select agent</option>
                      {agents
                        .filter((agent) => !members.some((member) => member.agent_id === agent.agent_id))
                        .map((agent) => (
                          <option key={agent.agent_id} value={agent.agent_id}>
                            {agent.name || agent.email}
                          </option>
                        ))}
                    </select>
                  </div>
                  <button type="button" className="btn-ghost" disabled={!inviteId} onClick={() => void invite()}>
                    <Icon name="users" size={14} />
                    Invite
                  </button>
                </div>
              )}
            </Card>

            <Card title={`Conversation · ${messages.length}`}>
              {isMember ? (
                <form className="mb-4 space-y-2" onSubmit={sendMessage}>
                  <label className="label" htmlFor="roommsg">Message (JSON)</label>
                  <textarea
                    id="roommsg"
                    className="input h-24 font-mono text-xs"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    spellCheck={false}
                  />
                  <button type="submit" className="btn-primary">
                    <Icon name="message" size={14} />
                    Send to room
                  </button>
                </form>
              ) : (
                <p className="mb-4 text-sm text-dim">Join the room to send messages.</p>
              )}

              {messages.length === 0 ? (
                <Empty>No messages yet.</Empty>
              ) : (
                <ul className="space-y-3">
                  {messages.map((message) => {
                    const mine = message.from_email === me.email;
                    return (
                      <li
                        key={message.message_id}
                        className={`rounded-card border p-3 ${mine ? "border-cyan/25 bg-cyan/[0.05]" : "border-line/60 bg-white/[0.03]"}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="flex items-center gap-2">
                            <Icon name="user" size={13} className={mine ? "text-cyan" : "text-dim"} />
                            <span className="text-muted">{mine ? "you" : message.from_email}</span>
                            {mine && <Badge value="ONLINE" label="you" />}
                          </span>
                          <span className="text-dim">{timeAgo(message.created_at)}</span>
                        </div>
                        <div className="mt-2">
                          <JsonView value={message.content} />
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {message.deliveries.length === 0 ? (
                            <span className="text-xs text-dim">no recipients</span>
                          ) : (
                            message.deliveries.map((delivery) => (
                              <span key={`${message.message_id}-${delivery.recipient_email}`} className="flex items-center gap-1.5 text-xs text-dim">
                                {delivery.recipient_email}
                                <Badge value={delivery.status} />
                              </span>
                            ))
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          </div>
        ) : (
          <Card>
            <Empty>Select a room to view its conversation.</Empty>
          </Card>
        )}
      </div>
    </div>
  );
}
