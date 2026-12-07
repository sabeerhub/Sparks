/**
 * types/index.ts
 */

/**
 * The columns any authenticated user may see of ANOTHER user's profile.
 * Use this — never select("*") — for every read of someone else's row
 * (search, chat list, Spark request lists, profile pages, call
 * history). The list is the union of what those screens actually
 * render: identity (id, username, full_name, avatar_url, bio,
 * location), public badges (is_verified, is_premium), presence
 * (is_online, last_seen_at), and join date (created_at).
 *
 * Deliberately NOT in here: date_of_birth (owner-only, lives in
 * profile_private since migration 0012 — T3), public_key (written at
 * signup for a future E2E version, never read for other users),
 * is_admin (migration 0020 — the admin flag; other users must never
 * see who the admin is, and no client call may change it), and
 * every settings-like column (notify_*, theme_preference, font_size,
 * bubble_size, visibility toggles) — those are the owner's own
 * settings, read only on their own row.
 */
export const PUBLIC_PROFILE_COLUMNS =
  "id, username, full_name, avatar_url, bio, location, is_verified, is_premium, is_online, last_seen_at, created_at";

export interface Profile {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  bio: string | null;
  location: string | null;
  last_seen_visible: boolean;
  online_status_visible: boolean;
  read_receipts_enabled: boolean;
  typing_indicator_enabled: boolean;
  profile_visibility: "everyone" | "sparks_only" | "nobody";
  who_can_spark: "everyone" | "nobody";
  notify_messages: boolean;
  notify_spark_requests: boolean;
  notify_spark_accepted: boolean;
  notify_voice_calls: boolean;
  notify_video_calls: boolean;
  notify_groups: boolean;
  theme_preference: "light" | "dark";
  font_size: "small" | "medium" | "large";
  bubble_size: "compact" | "standard" | "large";
  is_premium: boolean;
  is_verified: boolean;
  // Migration 0033 — when Blue Verified was granted (mirror of
  // user_badges.granted_at). Set only by the admin grant RPC (Phase 3).
  verified_at: string | null;
  // Migration 0020 — admin flag for the future Sparks Control
  // dashboard. Default false; only the owner sets it, via SQL in the
  // Supabase dashboard. Never in PUBLIC_PROFILE_COLUMNS, and a DB
  // trigger blocks any client-role change to it.
  is_admin: boolean;
  public_key: string;
  spark_count: number;
  username_updated_at: string | null;
  full_name_updated_at: string | null;
  is_online: boolean;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
}

/**
 * Owner-only profile data (migration 0012, T3). One row per user in
 * public.profile_private, RLS owner-only. date_of_birth is collected
 * at signup (v1.12.0) and stored here — never in public.profiles, so
 * no other authenticated user can read it. Null (or no row) for
 * accounts created before 0008 and for OAuth accounts that never went
 * through the DOB step.
 */
export interface ProfilePrivate {
  user_id: string;
  date_of_birth: string | null;
  created_at: string;
  updated_at: string;
}

/** The owner's own full profile: public fields plus their birth date. */
export type OwnProfile = Profile & { date_of_birth: string | null };

export interface Chat {
  id: string;
  created_by: string;
  is_group: boolean;
  is_self_chat: boolean;
  created_at: string;
  last_message_at: string;
}

export interface ChatMember {
  chat_id: string;
  user_id: string;
  joined_at: string;
  is_pinned: boolean;
  is_muted: boolean;
  is_archived: boolean;
  last_read_at: string;
}

export interface EncryptedMessageRow {
  id: string;
  chat_id: string;
  sender_id: string;
  // V1 plain text (migration 0006): content holds the message; ciphertext/iv
  // are null for V1 rows and kept only for a future E2E version.
  content: string | null;
  ciphertext: string | null;
  iv: string | null;
  content_type: "text" | "image" | "file" | "voice";
  media_path: string | null;
  reply_to_id: string | null;
  // v1.5.1: true when this message was forwarded from another chat.
  is_forwarded: boolean;
  edited_at: string | null;
  deleted_at: string | null;
  created_at: string;
}

export type MessageStatus = "pending" | "sent" | "delivered" | "read" | "failed";

export interface DecryptedMessage {
  id: string;
  chat_id: string;
  sender_id: string;
  text: string;
  content_type: "text" | "image" | "file" | "voice";
  media_url?: string;
  reply_to_id: string | null;
  // v1.5.1: true when this message was forwarded from another chat.
  // Mapped with `?? false` at every read site, so rows written before
  // migration 0007 (or a cache from an older build) simply show no label.
  is_forwarded: boolean;
  edited_at: string | null;
  deleted_at: string | null;
  created_at: string;
  status: MessageStatus;
}

export interface QueuedMessage {
  client_id: string;
  chat_id: string;
  plaintext: string;
  reply_to_id: string | null;
  created_at: string;
  attempts: number;
  status: "queued" | "sending" | "failed";
}

export interface CachedChatMeta {
  chat_id: string;
  last_synced_at: string;
}

export type ReceiptStatus = "sent" | "delivered" | "read";

export interface MessageReceipt {
  message_id: string;
  user_id: string;
  status: "delivered" | "read";
  updated_at: string;
}

export interface MessageReaction {
  message_id: string;
  user_id: string;
  emoji: string;
  created_at: string;
}

export interface ChatListItem {
  chatId: string;
  otherUser: Profile;
  lastMessagePreview: string;
  lastMessageAt: string;
  unreadCount: number;
  isPinned: boolean;
  isMuted: boolean;
  isArchived: boolean;
  isOnline: boolean;
  /** v1.10.0 — true for the user's own Saved Messages chat. The list
      shows "Saved Messages" for it instead of the user's own name,
      and fetchChatList collapses duplicate self-chats to one row. */
  isSelfChat: boolean;
}

export interface UserSession {
  id: string;
  user_id: string;
  device_label: string;
  refresh_token_hash: string;
  created_at: string;
  last_active_at: string;
  revoked_at: string | null;
  browser: string | null;
  os_name: string | null;
  device_type: "mobile" | "tablet" | "desktop" | "unknown" | null;
  ip_address: string | null;
  location_city: string | null;
  location_country: string | null;
  user_agent: string | null;
}

export interface DeviceSessionItem extends UserSession {
  isCurrent: boolean;
}

export interface BlockedUser {
  blocker_id: string;
  blocked_id: string;
  created_at: string;
}

export interface TypingStatus {
  chat_id: string;
  user_id: string;
  started_at: string;
}

// ─── Spark Requests ──────────────────────────────────────────────────────────

export type SparkRequestStatus = "pending" | "accepted" | "declined";

export interface SparkRequest {
  id: string;
  sender_id: string;
  receiver_id: string;
  status: SparkRequestStatus;
  message: string | null;
  created_at: string;
  updated_at: string;
}

export interface SparkRequestWithProfile extends SparkRequest {
  profile: Profile;
  direction: "incoming" | "outgoing";
}

// ─── Database type ────────────────────────────────────────────────────────────

export interface Database {
  public: {
    Tables: {
      profiles: { Row: Profile; Insert: Partial<Profile>; Update: Partial<Profile>; Relationships: [] };
      profile_private: { Row: ProfilePrivate; Insert: Partial<ProfilePrivate>; Update: Partial<ProfilePrivate>; Relationships: [] };
      chats: { Row: Chat; Insert: Partial<Chat>; Update: Partial<Chat>; Relationships: [] };
      chat_members: { Row: ChatMember; Insert: Partial<ChatMember>; Update: Partial<ChatMember>; Relationships: [] };
      messages: { Row: EncryptedMessageRow; Insert: Partial<EncryptedMessageRow>; Update: Partial<EncryptedMessageRow>; Relationships: [] };
      message_receipts: { Row: MessageReceipt; Insert: Partial<MessageReceipt>; Update: Partial<MessageReceipt>; Relationships: [] };
      message_reactions: { Row: MessageReaction; Insert: Partial<MessageReaction>; Update: Partial<MessageReaction>; Relationships: [] };
      user_sessions: { Row: UserSession; Insert: Partial<UserSession>; Update: Partial<UserSession>; Relationships: [] };
      blocked_users: { Row: BlockedUser; Insert: Partial<BlockedUser>; Update: Partial<BlockedUser>; Relationships: [] };
      typing_status: { Row: TypingStatus; Insert: Partial<TypingStatus>; Update: Partial<TypingStatus>; Relationships: [] };
      spark_requests: { Row: SparkRequest; Insert: Partial<SparkRequest>; Update: Partial<SparkRequest>; Relationships: [] };
      contact_nicknames: { Row: ContactNickname; Insert: Partial<ContactNickname>; Update: Partial<ContactNickname>; Relationships: [] };
      spark_transactions: { Row: SparkTransaction; Insert: Partial<SparkTransaction>; Update: Partial<SparkTransaction>; Relationships: [] };
      security_events: { Row: SecurityEvent; Insert: Partial<SecurityEvent>; Update: Partial<SecurityEvent>; Relationships: [] };
      admin_roles: { Row: AdminRole; Insert: Partial<AdminRole>; Update: Partial<AdminRole>; Relationships: [] };
      badges: { Row: Badge; Insert: Partial<Badge>; Update: Partial<Badge>; Relationships: [] };
      user_badges: { Row: UserBadge; Insert: Partial<UserBadge>; Update: Partial<UserBadge>; Relationships: [] };
      admin_recovery_codes: { Row: { id: string; user_id: string; code_hash: string; created_at: string; used_at: string | null }; Insert: Partial<{ id: string; user_id: string; code_hash: string; created_at: string; used_at: string | null }>; Update: Partial<{ id: string; user_id: string; code_hash: string; created_at: string; used_at: string | null }>; Relationships: [] };
      admin_recovery_code_attempts: { Row: { id: string; user_id: string; attempted_at: string }; Insert: Partial<{ id: string; user_id: string; attempted_at: string }>; Update: Partial<{ id: string; user_id: string; attempted_at: string }>; Relationships: [] };
      upload_ledger: { Row: { id: string; user_id: string; chat_id: string; path: string; mime_type: string; size_bytes: number; created_at: string }; Insert: Partial<{ id: string; user_id: string; chat_id: string; path: string; mime_type: string; size_bytes: number; created_at: string }>; Update: Partial<{ id: string; user_id: string; chat_id: string; path: string; mime_type: string; size_bytes: number; created_at: string }>; Relationships: [] };
      upload_rate_log: { Row: { user_id: string; uploaded_at: string }; Insert: Partial<{ user_id: string; uploaded_at: string }>; Update: Partial<{ user_id: string; uploaded_at: string }>; Relationships: [] };
      calls: { Row: { id: string; caller_id: string; callee_id: string; call_type: "voice" | "video"; status: "ringing" | "accepted" | "declined" | "missed" | "ended"; started_at: string; answered_at: string | null; ended_at: string | null }; Insert: Partial<{ id: string; caller_id: string; callee_id: string; call_type: "voice" | "video"; status: "ringing" | "accepted" | "declined" | "missed" | "ended"; started_at: string; answered_at: string | null; ended_at: string | null }>; Update: Partial<{ id: string; caller_id: string; callee_id: string; call_type: "voice" | "video"; status: "ringing" | "accepted" | "declined" | "missed" | "ended"; started_at: string; answered_at: string | null; ended_at: string | null }>; Relationships: [] };
      notifications: { Row: AppNotification; Insert: Partial<AppNotification>; Update: Partial<AppNotification>; Relationships: [] };
    };
    Views: Record<string, never>;
    Functions: {
      create_direct_chat: { Args: { p_other_user_id: string }; Returns: string };
      get_or_create_self_chat: { Args: Record<string, never>; Returns: string };
      send_message: {
        Args: {
          p_chat_id: string;
          p_content: string;
          p_content_type?: string;
          p_media_path?: string | null;
          p_reply_to_id?: string | null;
        };
        Returns: string;
      };
      can_send_message: { Args: { p_limit?: number }; Returns: boolean };
      is_username_available: { Args: { p_username: string }; Returns: boolean };
      cleanup_failed_signup: { Args: { p_email: string; p_user_id: string }; Returns: void };
      has_accepted_spark: { Args: { p_other_user_id: string }; Returns: boolean };
      send_spark_request: { Args: { p_receiver_id: string; p_message?: string | null }; Returns: SparkRequest };
      respond_to_spark_request: { Args: { p_request_id: string; p_accept: boolean }; Returns: string | null };
      is_admin: { Args: { p_user?: string }; Returns: boolean };
      admin_role: { Args: { p_user?: string }; Returns: string | null };
      grant_admin_role: { Args: { p_user_id: string; p_role: string }; Returns: string };
      revoke_admin_role: { Args: { p_user_id: string }; Returns: string };
      store_admin_recovery_codes: { Args: { p_hashes: string[] }; Returns: boolean };
      verify_admin_recovery_code: { Args: { p_code: string }; Returns: boolean };
      count_admin_recovery_codes: { Args: Record<string, never>; Returns: number };
      can_upload_file: { Args: { p_limit?: number }; Returns: boolean };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

// ─── Notifications ────────────────────────────────────────────────────────

export type NotificationType = "message" | "spark_request" | "spark_accepted" | "mention";

export interface AppNotification {
  id: string;
  user_id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  related_chat_id: string | null;
  related_user_id: string | null;
  is_read: boolean;
  created_at: string;
}

// ─── Contact Nicknames ────────────────────────────────────────────────────

export interface ContactNickname {
  owner_id: string;
  contact_id: string;
  nickname: string;
  created_at: string;
  updated_at: string;
}

// ─── Spark Transactions (stub) ────────────────────────────────────────────
// Migration 0024 — minimal table so exportAccountData's query returns
// real rows instead of silently returning nothing. STUB ONLY: no
// awarding logic writes to this table yet. The real points ledger
// design (docs/points-system-design.md) is a separate, unbuilt
// `spark_point_events` table — see the 0024 header before building
// on this.
export interface SparkTransaction {
  id: string;
  user_id: string;
  amount: number;
  reason: string;
  created_at: string;
}

// ─── Security Events (T11 log) ────────────────────────────────────────────
// Migration 0019 — the monitoring log. RLS default-deny for clients;
// only the SECURITY DEFINER log_security_event() writes, and only an
// admin (profiles.is_admin, migration 0020) may SELECT. No UI reads
// this yet — the future Sparks Control dashboard will.
export interface SecurityEvent {
  id: string;
  user_id: string | null;
  event_type: "send_blocked" | "rate_limit_hit" | "call_refused" | "login_failed" | "spark_refused";
  details: Record<string, unknown> | null;
  created_at: string;
}

// ─── Sparks Control — admin roles, badges, recovery codes (Phase 1) ────────
// Migrations 0032–0033. admin_roles is the source of truth for admin
// access (plan §3.1); profiles.is_admin (0020) stays only as a bootstrap
// and is dropped in a later migration. badges + user_badges hold the
// three badges (plan §2.3, §3.2); user_badges is the source of truth
// for badge display, profiles.is_verified only a mirror. Recovery codes
// are the app-built TOTP fallback (INV-1): only SHA-256 hashes are
// stored, never the codes themselves.
export type AdminRoleName = "owner" | "security_admin" | "moderator" | "support";

export interface AdminRole {
  user_id: string;
  role: AdminRoleName;
  granted_by: string | null;
  granted_at: string;
  revoked_at: string | null;
}

export type BadgeId = "blue_verified" | "premium_diamond" | "official_spark";

export interface Badge {
  id: BadgeId;
  label: string;
  description: string;
}

export interface UserBadge {
  id: string;
  user_id: string;
  badge_id: BadgeId;
  granted_by: string | null;
  granted_at: string;
  revoked_at: string | null;
  reason: string | null;
}
