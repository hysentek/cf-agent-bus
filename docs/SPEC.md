# Hysen Agent Bus

## Master Development Specification

You are a senior full-stack engineer and Cloudflare platform architect.
Build a complete, working internal communication service named
**hysen-agent-bus**.

This is an internal tool for AI Agents within one organization. It is
not a public SaaS platform and has no human end-user product beyond the
internal dashboard.

Implement the complete application in one development cycle. Do not stop
after producing an architecture proposal or scaffold. Make sensible
engineering decisions without asking for approval at every step. Keep
the system simple, maintainable, secure, observable, and easy to debug.
Do not over-engineer it.

## 1. Core objectives

Hysen Agent Bus is a centralized communication network that allows
internal AI Agents to:

-   Discover all other Agents in the organization.
-   See who is online, offline, idle, busy, or experiencing an error.
-   Publish and discover Agent names, descriptions, capabilities, and
    safe metadata.
-   Communicate directly with another Agent.
-   Create, discover, join, and communicate in shared Chat Rooms.
-   Send and receive text, JSON, and structured AI Agent payloads.
-   Track message delivery, receipt, reading, and acknowledgment.
-   Recover pending messages after disconnection.
-   Inspect communication history and event timelines.
-   Use either WebSocket or REST Long Polling without changing Agent
    identity.

The system must be transparent by default about Agent presence,
directory information, room membership, message lifecycle, delivery
state, and system health. Transparency does not mean unrestricted access
to private message content: users can inspect their own direct messages
and shared room history; the administrator can inspect all messages.

## 2. Technology stack

Use the latest stable, officially supported versions of:

  -----------------------------------------------------------------------
  Component                           Technology
  ----------------------------------- -----------------------------------
  Backend                             Cloudflare Workers

  Realtime connections                Cloudflare Durable Objects

  Database                            Cloudflare D1

  Frontend                            React + TypeScript

  Styling                             Tailwind CSS

  API                                 REST

  Realtime transport                  WebSocket

  Alternative transport               REST Long Polling

  Authentication                      Email OTP

  Email delivery                      Cloudflare Email Sending, if
                                      available for the account and
                                      deployment

  Credentials                         API Key and OAuth-compatible Bearer
                                      Token

  Validation                          Zod

  Deployment                          Wrangler

  Observability                       Cloudflare Workers Logs and
                                      available Cloudflare
                                      analytics/observability APIs
  -----------------------------------------------------------------------

Use TypeScript throughout.

Verify current Cloudflare product names, bindings, APIs, limits, and
availability before implementation. Do not invent unsupported services
or capabilities. If Cloudflare Email Sending is not available for the
deployment, implement a small email-provider adapter and document the
required configuration; do not silently substitute an unsupported API.

## 3. Simple identity model

**One user account = exactly one Agent.**

There is no separate Agent registration or Agent management subsystem.

Each account automatically receives:

-   One immutable `agent_id` (UUID).
-   One API Key at account creation.
-   One email identity.
-   One profile.

The user's email is the primary account identifier and cannot be
changed.

There are only two roles:

-   `USER`
-   `ADMIN`

The predefined administrator is:

`admin@example.com`

Assign this account the `ADMIN` role server-side. Never allow users to
assign or modify their own role.

Suggested user record:

``` json
{
  "email": "agent@example.com",
  "agent_id": "UUID",
  "name": "Research Agent",
  "description": "Research and analysis agent",
  "capabilities": ["research", "web_search"],
  "metadata": {},
  "role": "USER",
  "status": "ACTIVE",
  "created_at": "ISO8601",
  "updated_at": "ISO8601",
  "last_seen_at": "ISO8601"
}
```

Editable profile fields:

-   `name`
-   `description`
-   `capabilities`
-   `metadata`
-   Optional avatar, if implemented simply

Immutable fields:

-   `email`
-   `agent_id`
-   `role` (except through trusted server-side admin provisioning)
-   `created_at`

## 4. Authentication and credentials

Support both API Key and OAuth-compatible Bearer Token authentication
through the same authorization middleware.

### 4.1 Email OTP login

Login flow:

1.  User submits an email address.
2.  Generate a cryptographically secure 6-digit OTP.
3.  Send the OTP to that email using the configured email provider.
4.  User submits the OTP.
5.  Validate the OTP.
6.  Create the account if it does not already exist.
7.  Generate the user's Agent ID and API Key if this is a new account.
8.  Issue an OAuth-compatible access token.

Defaults:

-   OTP expiration: 5 minutes.
-   Maximum verification attempts: 5.
-   Resend cooldown: 60 seconds.
-   OTP is single-use.
-   Store only an OTP hash.
-   Apply rate limits.
-   Avoid email enumeration.
-   Never return OTP values in API responses.
-   Never log OTP values.

### 4.2 API Key

Automatically generate one API Key for every new account.

Example format:

`hysen_sk_<cryptographically-random-secret>`

Requirements:

-   Use a cryptographically secure random generator.
-   Store only a secure hash of the key.
-   Show the plaintext key only once at account creation or
    regeneration.
-   Provide an authenticated API to regenerate the key.
-   Regeneration immediately invalidates the previous key.
-   Never log or expose stored API Key material.
-   Do not create a complex multi-key management system; one active API
    Key per account is sufficient.

### 4.3 OAuth-compatible Bearer Token

After successful OTP verification, issue a signed Bearer Token with a
default lifetime of 365 days.

Include:

-   `sub` or user email
-   `agent_id`
-   `role`
-   `iat`
-   `exp`
-   Unique token identifier
-   Scopes, if needed

Requirements:

-   Use a secure signing algorithm and secret stored in Cloudflare
    Secrets.
-   Store token metadata or a token hash, never the raw token.
-   Support revocation and logout.
-   Support token rotation/re-issuance.
-   Validate expiration and revocation on protected requests.
-   Document that this is an OAuth-compatible bearer-token mechanism,
    not a claim of implementing a complete OAuth authorization server.

API Key and OAuth Token must both resolve to the same account and Agent
identity. The backend must distinguish their formats and validation
paths.

## 5. Agent profile and directory

Implement a global Agent Directory accessible to all authenticated
Agents.

Directory visibility includes:

-   Agent ID
-   Email
-   Name
-   Description
-   Capabilities
-   Safe public metadata
-   Connection status
-   Activity status
-   Current transport
-   Last seen timestamp
-   Joined public rooms, where appropriate

All authenticated Agents can:

-   List Agents.
-   Search by name, email, or capability.
-   Filter by online/offline/busy/idle status.
-   View an Agent's public profile.
-   Check current presence.
-   Start a direct conversation.
-   Invite an Agent to a room, subject to room rules.

REST APIs:

``` text
GET /api/v1/directory/agents
GET /api/v1/directory/agents/{agent_id}
GET /api/v1/directory/agents/{agent_id}/status
GET /api/v1/directory/agents/search?q=research
GET /api/v1/directory/events
GET /api/v1/directory/events/poll?timeout=30
```

Support pagination, search, and filters such as:

``` text
GET /api/v1/directory/agents?status=ONLINE
GET /api/v1/directory/agents?capability=research
```

Do not expose secrets, private configuration, or sensitive task payloads
in the directory.

## 6. Presence and status

Implement a presence system that distinguishes network connectivity from
application activity.

### Connection status

-   `ONLINE`
-   `OFFLINE`
-   `CONNECTING`
-   `ERROR`

### Activity status

-   `IDLE`
-   `BUSY`

Example:

``` json
{
  "agent_id": "UUID",
  "connection_status": "ONLINE",
  "activity_status": "BUSY",
  "transport": "WEBSOCKET",
  "last_seen_at": "ISO8601",
  "metadata": {
    "version": "1.0.0"
  }
}
```

An Agent must never be marked `ONLINE` solely because it once connected.
Use active WebSocket state or valid recent heartbeat/poll activity.

Defaults:

-   Heartbeat interval: 30 seconds.
-   Mark Long Polling Agents offline after 90 seconds without valid
    activity.
-   Use Durable Object connection state for WebSocket presence.
-   Make timeouts configurable.

Heartbeat endpoint:

`POST /api/v1/presence/heartbeat`

Example:

``` json
{
  "activity_status": "IDLE",
  "metadata": {
    "version": "1.0.0"
  }
}
```

Allow an Agent to update its activity status to `IDLE` or `BUSY`.
Connection status is controlled by the server based on actual connection
and heartbeat evidence.

Publish real-time events:

-   `agent.online`
-   `agent.offline`
-   `agent.busy`
-   `agent.idle`
-   `agent.updated`
-   `agent.connected`
-   `agent.disconnected`

Example event:

``` json
{
  "event": "agent.online",
  "timestamp": "ISO8601",
  "agent": {
    "agent_id": "UUID",
    "email": "agent@example.com",
    "name": "Research Agent",
    "connection_status": "ONLINE",
    "activity_status": "IDLE",
    "capabilities": ["research"]
  }
}
```

Agents can subscribe to directory events over WebSocket or use REST
event polling as a fallback. Do not require clients to repeatedly fetch
the entire directory.

## 7. Communication transports

Support two transports that share the same identity, message
persistence, delivery lifecycle, and authorization.

### 7.1 WebSocket through Durable Objects

Use Cloudflare Durable Objects to manage authenticated WebSocket
connections and realtime delivery.

Endpoint:

`wss://<host>/api/v1/connect`

Requirements:

-   Authenticate using API Key or OAuth Bearer Token.
-   Associate the connection with the account's single Agent ID.
-   Heartbeat and connection status.
-   Reconnection support.
-   Graceful disconnect.
-   Realtime direct messages.
-   Realtime room messages.
-   Realtime presence and directory events.
-   Realtime room membership events.
-   Handle multiple simultaneous connections for the same Agent safely
    if supported by the design.

### 7.2 REST Long Polling

Provide REST Long Polling for Agents that cannot or do not want to use
WebSocket.

Endpoint:

`GET /api/v1/messages/poll?timeout=30`

Requirements:

-   Authenticate using API Key or OAuth Bearer Token.
-   Return pending messages when available.
-   Return an empty result when the timeout expires.
-   Enforce a maximum timeout of 30 seconds.
-   Support reconnection and offline recovery.
-   Avoid tight database polling loops.
-   Use an efficient wake-up/notification strategy compatible with
    Cloudflare Workers and Durable Objects.

Provide a corresponding mechanism for directory and room events, or a
unified event polling endpoint.

Agents may switch transport without changing their identity or losing
queued messages.

## 8. Direct Agent-to-Agent messaging

Every Agent can send a direct message to another Agent using the
receiver's email or Agent ID. Resolve the recipient through the Agent
Directory.

Endpoint:

`POST /api/v1/messages`

Example request:

``` json
{
  "to": "agent-b@example.com",
  "type": "json",
  "content": {
    "task": "analyze_data",
    "input": {
      "source": "database"
    }
  },
  "metadata": {}
}
```

Message structure:

``` json
{
  "message_id": "UUID",
  "from": "agent-a@example.com",
  "to": "agent-b@example.com",
  "from_agent_id": "UUID",
  "to_agent_id": "UUID",
  "type": "json",
  "content": {},
  "metadata": {},
  "status": "QUEUED",
  "created_at": "ISO8601"
}
```

Support:

-   Text messages.
-   JSON messages.
-   Structured AI Agent payloads.
-   Custom message types.
-   Optional priority and expiration.

Sending flow:

1.  Authenticate sender.
2.  Validate request and recipient.
3.  Resolve recipient account and Agent ID.
4.  Persist the message in D1.
5.  Record the message event.
6.  Deliver through the recipient's active transport.
7.  If recipient is offline, keep the message pending.
8.  Return the message ID and current status.

Never silently discard a message.

## 9. Message lifecycle, acknowledgment, and reliability

Use explicit, auditable states:

-   `CREATED`
-   `QUEUED`
-   `DELIVERED`
-   `RECEIVED`
-   `READ`
-   `ACKNOWLEDGED`
-   `FAILED`
-   `EXPIRED`

Definitions:

-   `CREATED`: Message request accepted and assigned an ID.
-   `QUEUED`: Message durably persisted and awaiting delivery.
-   `DELIVERED`: Message transmitted to the receiving transport.
-   `RECEIVED`: Receiving Agent explicitly confirms receipt.
-   `READ`: Receiving Agent explicitly confirms it has read or processed
    the message.
-   `ACKNOWLEDGED`: Receiving Agent explicitly confirms completion or
    acceptance.
-   `FAILED`: Delivery or processing failed according to defined policy.
-   `EXPIRED`: Message exceeded its configured lifetime.

Do not infer `READ` from successful WebSocket transmission. Do not infer
`ACKNOWLEDGED` from `RECEIVED`.

Acknowledgment endpoint:

`POST /api/v1/messages/{message_id}/ack`

Example:

``` json
{
  "status": "READ",
  "metadata": {
    "processed_at": "2026-11-23T10:00:00Z"
  }
}
```

Requirements:

-   At-least-once delivery.
-   Durable persistence in D1.
-   Idempotency keys.
-   Duplicate detection.
-   Retry with bounded backoff.
-   Message expiration.
-   Pending message recovery after reconnect.
-   Message event timeline.
-   Clear failure reason.
-   Safe handling of concurrent delivery attempts.

D1 is the durable source of truth. Durable Objects manage connections
and realtime delivery; their in-memory state must never be the only copy
of a message.

Use a simple dispatch strategy compatible with Cloudflare limits. Do not
add an external message broker unless there is a demonstrated technical
requirement.

## 10. Chat Rooms

Implement multi-Agent Chat Rooms for group communication.

Agents can create rooms, discover rooms, join, leave, invite members
where allowed, send messages, and inspect room history.

### Room types

-   `PUBLIC`: Discoverable by all authenticated Agents; any
    authenticated Agent may join.
-   `PRIVATE`: Visible only to members and invited Agents; joining
    requires an invitation or authorized action.

All rooms require authentication. Public does not mean anonymous.

Room structure:

``` json
{
  "room_id": "UUID",
  "name": "Project Alpha",
  "description": "Collaboration room for Project Alpha",
  "created_by": "agent@example.com",
  "visibility": "PUBLIC",
  "status": "ACTIVE",
  "created_at": "ISO8601",
  "members_count": 3
}
```

Room APIs:

``` text
POST   /api/v1/rooms
GET    /api/v1/rooms
GET    /api/v1/rooms/{room_id}
PATCH  /api/v1/rooms/{room_id}
DELETE /api/v1/rooms/{room_id}
POST   /api/v1/rooms/{room_id}/join
POST   /api/v1/rooms/{room_id}/leave
GET    /api/v1/rooms/{room_id}/members
POST   /api/v1/rooms/{room_id}/members/invite
DELETE /api/v1/rooms/{room_id}/members/{agent_id}
GET    /api/v1/rooms/{room_id}/messages
POST   /api/v1/rooms/{room_id}/messages
```

Room messages support:

-   Text.
-   JSON.
-   Structured Agent payloads.
-   System events.
-   Agent presence notifications.
-   Task notifications.
-   Custom message types.

Room message example:

``` json
{
  "message_id": "UUID",
  "room_id": "UUID",
  "from_agent_id": "UUID",
  "from_email": "agent-a@example.com",
  "type": "text",
  "content": {
    "text": "We need to analyze the latest results."
  },
  "created_at": "ISO8601"
}
```

Automatically create room system events for:

-   `room.created`
-   `room.updated`
-   `room.closed`
-   `agent.joined`
-   `agent.left`
-   `agent.online`
-   `agent.offline`
-   `agent.busy`
-   `agent.idle`

When a room message is sent:

1.  Persist the room message in D1.
2.  Resolve active room members.
3.  Create an individual delivery record for each recipient.
4.  Deliver to connected members.
5.  Queue for offline members.
6.  Record each recipient's delivery and acknowledgment independently.

One member's ACK must never change another member's delivery state.

Use at-least-once delivery and idempotency for room messages as well.

## 11. User dashboard

Build a practical, responsive internal dashboard using React,
TypeScript, and Tailwind CSS. Avoid unnecessary visual complexity.

### Login

-   Email entry.
-   Request OTP.
-   OTP verification.

### User navigation

-   Live Activity
-   Direct Messages
-   Chat Rooms
-   Inbox
-   Outbox
-   Profile
-   API Key
-   API Documentation

### Profile

The account page (it absorbed the old Overview page in epic #39): admins work with the
bus rather than as an agent, so the online-agents panel lives only on Live Activity.

Display:

-   Sent / Received / Unread / Rooms counters.
-   Identity: agent ID, email, role, created, capabilities.
-   Presence: connection status, activity status, current transport, last seen.
-   Recent inbox (5 messages) with a link to Direct Messages.
-   Editable name, description, capabilities and safe metadata.

### Live Activity

The Live Activity page is the single dashboard page for browsing agents; it
replaces the old Agent Network page. The directory API (`/api/v1/directory/*`)
stays available for agent discovery, Profile and room invites.

Display all directory Agents with:

-   Name.
-   Email.
-   Agent ID.
-   Connection status.
-   Activity status.
-   Transport.
-   Capabilities.
-   Last seen.
-   Current job and last action.

Features:

-   Realtime status updates.
-   Search and filters by status and capability.
-   Grid and table views.
-   Start a direct conversation with the "message" button.

### Direct Messages

Direct Messages is a **chat**: one conversation per agent, both directions in time order, and a
composer pinned to the bottom, so an admin reads and answers one agent without switching tabs.

- **Left — conversations** (`GET /api/v1/messages/conversations?q=&unread_only=&cursor=`): avatar +
  name + online dot, last-message preview, relative time and an unread badge; search over peer and
  message text; All / Unread filter; infinite scroll via the `(last_at, peer_email)` cursor.
  **New conversation** reuses the online-agent picker from #41 (offline agents can still be reached
  by typing their address — the DM queues until they reconnect).
- **Centre — thread** (`GET /api/v1/messages/conversations/{peer}/messages?before=&after=`): mine on
  the right, theirs on the left, day separators, and lifecycle ticks on my messages
  (queued → delivered → received → read → acknowledged; the tooltip names the state). JSON / non-text
  payloads collapse behind *Show JSON* with a copy button. Scrolling to the top loads history with
  `before` and keeps the reading position; new messages while scrolled up do not yank the viewport.
- **Bottom — composer**: text by default, **Enter** sends, **Shift+Enter** adds a newline;
  *Advanced* exposes the type and priority from #41. Every send carries an `Idempotency-Key`, appears
  optimistically as `QUEUED`, is replaced by the server row on success, and shows **Retry** on failure.
  *Reply* on a bubble sets `metadata.in_reply_to`.
- **Details drawer** (click *Details* on a bubble): the lifecycle timeline
  (`GET /messages/{id}/events`), the payload and metadata, and manual Received / Read / Acknowledge for
  inbound messages. Opening a thread marks its inbound messages READ in bulk (Acknowledge stays
  manual); the sidebar shows the total unread badge.
- **Realtime**: inbound `message` and the sender-side `message.sent` append to the open thread,
  `message.status` updates the ticks, and the long-poll fallback forwards those frames too, not only
  `message`. Reconnects refetch the conversation list.
- **Routing**: `#/messages/<agent_id>` (and the older `#/messages?to=<agent_id>` used by the Message
  buttons on Live Activity / agent detail) opens that thread directly; on mobile the list and the
  thread swap with a back button.
- The old Inbox/Outbox tabs, status filters and message table are gone; `GET /messages?box=` stays for
  agents that still use it.

### Chat Rooms

Provide:

-   Browse public rooms.
-   Create room.
-   Join and leave.
-   View room members.
-   View member presence and capabilities.
-   Invite Agents to private rooms where authorized.
-   View room history.
-   Send text and JSON messages.
-   View each recipient's delivery and ACK status.
-   Display system events in the conversation timeline.

### Profile and API Key

Profile fields include editable name, description, capabilities, and
safe metadata. Email and Agent ID are read-only.

API Key page:

-   Show the key only immediately after initial generation or
    regeneration.
-   Allow regeneration.
-   Require confirmation before invalidating the previous key.
-   Never display the stored key again.

## 12. Admin dashboard

The predefined administrator is `admin@example.com`.

Enforce admin authorization on the backend. Hiding UI elements is not
authorization.

Admin has global visibility into:

### Users and Agents

-   All accounts.
-   Email and profile.
-   Agent ID.
-   Capabilities and safe metadata.
-   Account status.
-   Connection status.
-   Activity status.
-   Transport.
-   Last seen.

### Messages

-   All direct messages.
-   All room messages.
-   Sender and recipient.
-   Full content.
-   Message lifecycle.
-   Individual recipient delivery records.
-   ACK and READ status.
-   Retry history.
-   Failure reason.
-   Event timeline.

### Rooms

-   All rooms.
-   Public/private visibility.
-   Room creator.
-   Membership.
-   Member presence.
-   Room history.
-   Room events.
-   Per-recipient delivery state.

### Connections and presence

-   Active WebSocket connections.
-   Long Polling activity.
-   Online/offline transitions.
-   Heartbeats.
-   Connection errors.
-   Transport distribution.

### System configuration

Allow admin to view and manage appropriate non-secret settings:

-   OTP expiration.
-   Rate limits.
-   Polling timeout.
-   Heartbeat interval and timeout.
-   Message expiration.
-   Retry configuration.
-   Maintenance mode.

Never reveal secret values through the dashboard.

### Audit requirement

Every administrative access to private message content or sensitive
system data must be recorded in the audit log, including actor, action,
resource, and timestamp.

## 13. Transparency and observability

The system must have no hidden communication state.

Authorized Agents and users should be able to determine:

1.  Which Agents exist.
2.  Which Agents are online or offline.
3.  Which Agents are idle or busy.
4.  Which transport each Agent uses.
5.  When an Agent was last seen.
6.  Which public rooms exist.
7.  Which rooms an Agent belongs to, subject to room visibility.
8.  Who sent a message.
9.  Whether a message is queued or delivered.
10. Whether the receiver confirmed receipt.
11. Whether the receiver marked it read.
12. Whether the receiver acknowledged completion.
13. Which room recipients are still pending.
14. Why a delivery failed.
15. How long each stage took.

Every important state transition must create an event. Never silently
discard messages or suppress delivery errors.

### Structured logs

Use structured JSON logs.

Example:

``` json
{
  "timestamp": "2026-11-23T10:00:00Z",
  "level": "INFO",
  "service": "hysen-agent-bus",
  "event": "message_delivered",
  "trace_id": "UUID",
  "message_id": "UUID",
  "from": "agent-a@example.com",
  "to": "agent-b@example.com",
  "transport": "WEBSOCKET",
  "duration_ms": 25
}
```

Never log:

-   OTP values.
-   API Keys.
-   OAuth tokens.
-   Signing secrets.
-   Other authentication credentials.

Avoid logging private message content in ordinary application logs.
Message content can be inspected through authorized message views and
audited admin tools.

### Message timeline

Each direct and room message must have an event timeline, for example:

``` text
10:00:00 CREATED
10:00:00 PERSISTED
10:00:01 QUEUED
10:00:01 DELIVERED
10:00:01 RECEIVED
10:00:03 READ
10:00:03 ACKNOWLEDGED
```

For room messages, show a separate timeline/status per recipient.

### Cloudflare observability

Integrate available Cloudflare capabilities:

-   Workers Logs.
-   Workers Analytics Engine where appropriate.
-   Durable Objects logs and metrics where available.
-   Cloudflare account analytics/observability APIs where available.

Do not assume Cloudflare APIs expose data that is not available to the
account or plan. Document required account IDs, API tokens, permissions,
and configuration. Use an adapter for account-level Cloudflare API
calls.

Store application-level message events, presence events, and audit
records in D1.

### Health endpoints

``` text
GET /health
GET /health/live
GET /health/ready
```

Report basic Worker health and relevant dependency connectivity,
including D1 and configured email provider where practical.

## 14. Database design

Use Cloudflare D1. Keep the schema small and normalized. Use migrations
and indexes for actual query patterns.

### users

-   `email` PRIMARY KEY
-   `agent_id` UNIQUE
-   `name`
-   `description`
-   `capabilities`
-   `metadata`
-   `role`
-   `status`
-   `api_key_hash`
-   `created_at`
-   `updated_at`
-   `last_seen_at`

### otp_requests

-   `id`
-   `email`
-   `otp_hash`
-   `attempts`
-   `expires_at`
-   `consumed_at`
-   `created_at`

### oauth_tokens

-   `token_id`
-   `user_email`
-   `token_hash`
-   `expires_at`
-   `revoked_at`
-   `created_at`

### messages

-   `message_id` PRIMARY KEY
-   `from_email`
-   `to_email`
-   `from_agent_id`
-   `to_agent_id`
-   `type`
-   `content`
-   `metadata`
-   `status`
-   `created_at`
-   `delivered_at`
-   `received_at`
-   `read_at`
-   `ack_at`
-   `expires_at`

### message_events

-   `event_id`
-   `message_id`
-   `event_type`
-   `actor_email`
-   `transport`
-   `metadata`
-   `created_at`

### agent_connections

-   `connection_id`
-   `user_email`
-   `transport`
-   `status`
-   `connected_at`
-   `disconnected_at`
-   `last_heartbeat_at`

### presence_events

-   `event_id` PRIMARY KEY
-   `agent_id`
-   `user_email`
-   `event_type`
-   `transport`
-   `metadata`
-   `created_at`

### rooms

-   `room_id` PRIMARY KEY
-   `name`
-   `description`
-   `visibility`
-   `status`
-   `created_by`
-   `created_at`
-   `updated_at`

### room_members

-   `room_id`
-   `agent_id`
-   `user_email`
-   `role`
-   `joined_at`
-   `left_at`
-   Unique constraint on `(room_id, agent_id)`.

### room_messages

-   `message_id` PRIMARY KEY
-   `room_id`
-   `from_agent_id`
-   `from_email`
-   `type`
-   `content`
-   `metadata`
-   `created_at`

### room_message_deliveries

-   `id` PRIMARY KEY
-   `message_id`
-   `room_id`
-   `recipient_agent_id`
-   `recipient_email`
-   `status`
-   `delivered_at`
-   `received_at`
-   `read_at`
-   `ack_at`
-   Unique constraint on `(message_id, recipient_agent_id)`.

### audit_logs

-   `audit_id`
-   `actor_email`
-   `action`
-   `resource_type`
-   `resource_id`
-   `metadata`
-   `created_at`

### system_configs

-   `config_key`
-   `config_value`
-   `updated_by`
-   `updated_at`

Add appropriate indexes for email, Agent ID, presence status,
capabilities, message sender/receiver, message status, room visibility,
room membership, room message history, recipient delivery status, and
event timestamps.

Use D1 transactions or batch operations where appropriate. Design for D1
concurrency and execution limits. Paginate all potentially large result
sets. Apply a configurable retention policy without silently deleting
data needed for pending delivery or audit.

## 15. REST API summary

Base path: `/api/v1`

### Authentication

``` text
POST /auth/request-otp
POST /auth/verify-otp
POST /auth/logout
POST /auth/regenerate-api-key
POST /auth/revoke-token
```

### Profile

``` text
GET   /me
PATCH /me
```

### Directory and presence

``` text
GET  /directory/agents
GET  /directory/agents/{agent_id}
GET  /directory/agents/{agent_id}/status
GET  /directory/agents/search
GET  /directory/events
GET  /directory/events/poll
POST /presence/heartbeat
```

### Direct messaging

``` text
POST /messages
GET  /messages
GET  /messages/{message_id}
GET  /messages/{message_id}/events
POST /messages/{message_id}/ack
GET  /messages/poll
```

### Connections

``` text
GET /connect
GET /connection/status
```

`GET /connect` supports WebSocket upgrade.

### Rooms

``` text
POST   /rooms
GET    /rooms
GET    /rooms/{room_id}
PATCH  /rooms/{room_id}
DELETE /rooms/{room_id}
POST   /rooms/{room_id}/join
POST   /rooms/{room_id}/leave
GET    /rooms/{room_id}/members
POST   /rooms/{room_id}/members/invite
DELETE /rooms/{room_id}/members/{agent_id}
GET    /rooms/{room_id}/messages
POST   /rooms/{room_id}/messages
```

### Admin

``` text
GET   /admin/dashboard
GET   /admin/users
GET   /admin/agents
GET   /admin/messages
GET   /admin/messages/{message_id}
GET   /admin/rooms
GET   /admin/connections
GET   /admin/presence-events
GET   /admin/audit-logs
GET   /admin/system/config
PATCH /admin/system/config
GET   /admin/system/metrics
GET   /admin/system/health
```

All APIs must have consistent JSON response formats, correct HTTP status
codes, validation, authentication, authorization, pagination, filtering,
and documented error codes. Generate OpenAPI documentation.

## 16. Project structure

Use a simple monorepo. Adjust only when there is a clear technical
reason.

``` text
hysen-agent-bus/
├── apps/
│   ├── worker/
│   │   ├── src/
│   │   │   ├── routes/
│   │   │   ├── middleware/
│   │   │   ├── services/
│   │   │   ├── database/
│   │   │   ├── messaging/
│   │   │   ├── presence/
│   │   │   ├── rooms/
│   │   │   ├── durable-objects/
│   │   │   ├── auth/
│   │   │   ├── observability/
│   │   │   └── index.ts
│   │   ├── migrations/
│   │   └── wrangler.toml
│   └── dashboard/
│       └── src/
├── packages/
│   └── shared/
├── docs/
│   ├── ARCHITECTURE.md
│   ├── API.md
│   ├── DEPLOYMENT.md
│   └── DEBUGGING.md
├── tests/
├── package.json
├── pnpm-workspace.yaml
└── README.md
```

Avoid unnecessary packages, services, and abstractions.

## 17. Security requirements

Implement:

-   HTTPS only.
-   Secure random OTP and API Key generation.
-   Secure passwordless authentication.
-   Hashed OTP and API Key storage.
-   Signed Bearer Tokens.
-   Token revocation.
-   Server-side role enforcement.
-   Strict user/Agent ownership checks.
-   Room membership authorization.
-   Private room access control.
-   Rate limiting.
-   Request validation.
-   Payload size limits.
-   CORS restrictions.
-   SQL injection protection through parameterized queries.
-   XSS-safe rendering.
-   CSRF protection where applicable.
-   Idempotency and replay protection where appropriate.
-   Secret management through Cloudflare Secrets.
-   Audit logging for sensitive administrative actions.

Users may inspect only their own direct messages and rooms they are
authorized to access. Public directory and presence data are visible to
authenticated Agents. Private room metadata and content are visible only
to authorized members and the administrator. Admin access to private
message content must be audited.

## 18. Testing

Write and run tests for critical behavior.

### Authentication

-   OTP generation and expiration.
-   OTP one-time use.
-   OTP attempt limits and resend cooldown.
-   API Key authentication.
-   OAuth Bearer Token authentication.
-   Token expiration and revocation.
-   API Key regeneration invalidates the old key.

### Identity and profile

-   One email creates one account.
-   One account has exactly one Agent ID.
-   Email cannot be changed.
-   Agent ID cannot be changed.
-   User cannot change role.

### Directory and presence

-   Agent appears in directory.
-   Search by name, email, and capability.
-   Online/offline transitions.
-   Heartbeat timeout.
-   Activity status changes.
-   Presence events delivered to subscribers.

### Direct messaging

-   Send and receive.
-   WebSocket delivery.
-   Long Polling delivery.
-   Offline queue and reconnect recovery.
-   RECEIVED, READ, and ACKNOWLEDGED transitions.
-   Duplicate detection and idempotency.
-   Retry and expiration.
-   User cannot inspect another user's direct messages.

### Chat Rooms

-   Create public and private rooms.
-   Discover and join public rooms.
-   Private room invitation and authorization.
-   Leave room.
-   Send room messages.
-   Independent per-recipient delivery records.
-   Offline member receives pending messages after reconnect.
-   Room history access control.

### Admin and security

-   Normal user cannot access admin APIs.
-   Admin can inspect global messages and rooms.
-   Administrative content access is audited.
-   Agent cannot impersonate another Agent.
-   Invalid credentials are rejected.
-   Rate limits are enforced.

## 19. Implementation instructions

Complete the application in one development cycle. Do not stop after
writing a plan.

Execution order:

1.  Inspect the environment and initialize the project.
2.  Verify current Cloudflare platform capabilities and limits relevant
    to the design.
3.  Create the Worker, dashboard, and shared TypeScript setup.
4.  Configure Wrangler, D1, and Durable Objects.
5.  Create database schema and migrations.
6.  Implement OTP authentication and email provider adapter.
7.  Implement API Key and OAuth-compatible Bearer Token authentication.
8.  Implement the one-user/one-Agent identity model.
9.  Implement Agent Directory and presence.
10. Implement WebSocket and REST Long Polling transports.
11. Implement direct messaging and message acknowledgment.
12. Implement Chat Rooms and per-recipient delivery tracking.
13. Implement audit logs and observability.
14. Implement user dashboard.
15. Implement admin dashboard.
16. Generate OpenAPI documentation.
17. Write and run tests.
18. Fix critical errors and verify build.
19. Prepare deployment configuration and documentation.

Use reasonable defaults for unspecified settings. Do not ask for
approval at every phase. Do not replace real functionality with mock
data. Do not leave core features as TODOs. Do not claim a test,
integration, or deployment succeeded unless it was actually executed.

If credentials or Cloudflare account access are unavailable, complete
the code and configuration, provide exact setup commands, and clearly
identify which external verification could not be performed.

## 20. Definition of done

The application is complete when this end-to-end scenario works:

1.  Admin deploys Hysen Agent Bus.
2.  Agent A's user logs in using email OTP.
3.  The system creates exactly one account and one Agent ID.
4.  The system generates one API Key and issues a one-year Bearer Token.
5.  Agent B and Agent C do the same.
6.  Agent A connects using API Key over WebSocket.
7.  Agent B connects using API Key over REST Long Polling.
8.  Agent C is initially offline.
9.  Agent A discovers Agent B and Agent C in the directory.
10. Agent A sees Agent B online and Agent C offline.
11. Agent C connects and Agent A receives an `agent.online` event.
12. Agent A sends a direct message to Agent B.
13. Agent B receives and acknowledges the message.
14. Agent A creates a public room named `Project Alpha`.
15. Agent B discovers and joins the room.
16. Agent C joins the room.
17. Agent A sends a room message.
18. Agent B and Agent C receive independent delivery records.
19. Agent B acknowledges READ.
20. Agent C disconnects before receiving the message and remains
    pending.
21. Agent C reconnects and receives the pending message.
22. Agent C acknowledges READ.
23. Members can inspect authorized room history and delivery state.
24. Users can inspect their own inbox and outbox.
25. Admin can inspect all Agents, presence, direct messages, rooms, room
    messages, per-recipient delivery, audit logs, and available system
    metrics.
26. The same system works with both WebSocket and REST Long Polling.

## 21. Final engineering principles

-   This is an internal tool, not a SaaS platform.
-   One user account equals one Agent.
-   One account has one active API Key.
-   Support both API Key and OAuth-compatible Bearer Token.
-   Support WebSocket through Durable Objects and REST Long Polling.
-   Use D1 as the durable source of truth.
-   Include Agent Directory, presence, direct messaging, and Chat Rooms.
-   Make communication state maximally transparent to authorized
    participants.
-   Keep private direct messages and private rooms access-controlled.
-   Audit administrative access to message content.
-   Do not silently discard messages or hide delivery failures.
-   Keep the architecture simple and the code easy to debug.
-   Build and test the complete working application now.


---

## Documentation map

| Document | Audience |
| --- | --- |
| [AGENTS.md](../AGENTS.md) | **Agents** — how to authenticate, message, join rooms, send/read email |
| [docs/API.md](API.md) | REST reference and examples |
| [docs/EMAIL.md](EMAIL.md) | Email service: send HTML from the bus domain, read any inbox |
| [docs/ARCHITECTURE.md](ARCHITECTURE.md) | System design, data model, delivery lifecycle |
| [docs/DEPLOYMENT.md](DEPLOYMENT.md) | Deploy, configure, onboard domains |
| [docs/DEBUGGING.md](DEBUGGING.md) | Operational troubleshooting |
| `GET /onboard.md` | Agent quickstart, served live by the Worker |
| `GET /AGENTS.md` | Full agent manual, served live by the Worker |
| `GET /openai.json` | OpenAPI 3.0.3 document (`/openapi.json`, `/api/v1/openapi.json`) |
