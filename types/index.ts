/**
 * types/index.ts
 */

/**
 * The columns any authenticated user may see of ANOTHER user's profile.
 * Use this — never select("*") — for every read of someone else's row
 * (search, chat list, Spark request lists, profile pages, call
 * history). The list is the union of what those screens actually
 * render: identity (id, username, full_name, avatar_url, bio,
 * website, location), public badges (is_verified, is_business_verified,
 * is_premium), presence (is_online, last_seen_at), and join date
 * (created_at).
 *
 * Deliberately NOT in here: date_of_birth (owner-only, lives in
 * profile_private since migration 0012 — T3), public_key (written at
 * signup for a future E2E version, never read for other users),
 * is_admin (migration 0020 — the admin flag; other users must never
 * see who the admin is, and no client call may change it), and
 * every settings-like column (notify_*, theme_preference, font_size,
 * bubble_size, visibility toggles) — those are the owner's own
 * settings, read only on their own row.
 *
 * F6 (migration 0063): these columns are ALSO the whole content of
 * the profiles_public view, and the profiles table itself is now
 * owner-only for SELECT — so reads of another user's profile MUST
 * go through PUBLIC_PROFILES_VIEW below, never .from("profiles").
 * Reading another user through the table returns no row at all.
 *
 * G3 (migration 0064): presence is NOT in here any more. is_online
 * and last_seen_at were removed from the view — a stranger could
 * read anyone's online dot and last seen straight from it, past
 * the toggles. Presence now comes only from
 * get_visible_presence() (chat header) and from the masked fields
 * inside get_chat_list()'s other_user JSON (chat-list dot), both
 * friend- and toggle-gated. The Profile interface keeps the two
 * fields because get_chat_list() still returns them that way.
 */
export const PUBLIC_PROFILE_COLUMNS =
  "id, username, full_name, avatar_url, bio, website, location, is_verified, is_business_verified, is_premium, created_at";

/**
 * F6 (migration 0063) — the restricted view over profiles: exactly
 * the PUBLIC_PROFILE_COLUMNS, and only for accounts that are not
 * closed (a closed account has no row here, so search and the
 * profile page keep hiding it without ever seeing the deletion
 * timestamp). Use this table name for EVERY read of another user's
 * profile. Reads of the caller's OWN row keep using "profiles"
 * (the owner-only SELECT policy still lets them read their own
 * full row, settings included).
 */
export const PUBLIC_PROFILES_VIEW = "profiles_public";

export interface Profile {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  bio: string | null;
  // Migration 0056 — the owner's link, set in Edit Profile and shown
  // as a tappable row under the bio. One link only, nullable.
  website: string | null;
  location: string | null;  last_seen_visible: boolean;
  online_status_visible: boolean;
  read_receipts_enabled: boolean;
  typing_indicator_enabled: boolean;
  // Migration 0055 — "Show my Sparks count" (Settings → Privacy,
  // default true). When true, accepted friends can see this user's
  // Sparks total on their profile; when false, nobody but the owner
  // sees it. Enforced server-side by get_visible_spark_total() —
  // the flag itself is NOT in PUBLIC_PROFILE_COLUMNS (a stranger
  // has no business reading the preference either).
  show_sparks_count: boolean;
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
  // Migration 0047 — gold Business badge mirror (business_gold).
  // Business accounts get gold, personal accounts get blue
  // (is_verified); a user holds at most one. Set only by the admin
  // grant RPC. The display rule everywhere: is_business_verified
  // → gold badge; else is_verified → blue badge; else no badge.
  is_business_verified: boolean;
  // Migration 0033 — when Blue Verified was granted (mirror of
  // user_badges.granted_at). Set only by the admin grant RPC (Phase 3).
  verified_at: string | null;
  // Migration 0020 — admin flag for the future Sparks Control
  // dashboard. Default false; only the owner sets it, via SQL in the
  // Supabase dashboard. Never in PUBLIC_PROFILE_COLUMNS, and a DB
  // trigger blocks any client-role change to it.
  is_admin: boolean;
  // Migration 0039 — account status (Sparks Control Phase 2). Only an
  // admin RPC may change these (guard trigger in 0039): a tampered
  // client cannot unsuspend or unban itself.
  account_status: "active" | "suspended" | "banned";
  status_reason: string | null;
  status_changed_at: string | null;
  status_changed_by: string | null;
  // Migration 0044 — account category. Personal accounts cannot
  // request verification (the company grants it to them directly);
  // business accounts may request with CAC/RC documents. Defaults
  // to 'personal'; only the owner may change it (guard trigger +
  // admin_set_account_category).
  account_category: "personal" | "business";
  public_key: string;
  spark_count: number;
  username_updated_at: string | null;
  full_name_updated_at: string | null;
  // G3 (0064): these two are NOT read from the profiles_public view
  // any more — they are only populated from get_chat_list()'s
  // masked other_user JSON (chat list) and from
  // get_visible_presence() (chat header). A Profile loaded through
  // the view leaves them undefined: no dot, no "last seen".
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

/**
 * One Sparks points ledger row (migration 0050). `reason` is the
 * plain-words explanation shown in the history screen ("You completed
 * your profile"); `reason_code` is the machine reason. Only the owner
 * can read their own rows (RLS on spark_transactions).
 */
export interface SparkPointEvent {
  id: string;
  amount: number;
  reason: string;
  reason_code:
    | "profile_complete"
    | "request_accepted"
    | "daily_conversation"
    | "voice_call"
    | "video_call";
  created_at: string;
}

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
  content_type: "text" | "image" | "file" | "voice" | "video";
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
  content_type: "text" | "image" | "file" | "voice" | "video";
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
      // Phase 3 — verification (migration 0040).
      verification_requests: { Row: VerificationRequest; Insert: Partial<VerificationRequest>; Update: Partial<VerificationRequest>; Relationships: [] };
      verification_evidence: { Row: VerificationEvidence; Insert: Partial<VerificationEvidence>; Update: Partial<VerificationEvidence>; Relationships: [] };
      admin_recovery_code_attempts: { Row: { id: string; user_id: string; attempted_at: string }; Insert: Partial<{ id: string; user_id: string; attempted_at: string }>; Update: Partial<{ id: string; user_id: string; attempted_at: string }>; Relationships: [] };
      // Phase 5 — audit & settings (migration 0043). admin_actions and
      // platform_settings are Phase 2 tables (migration 0039); legal_holds
      // is created by 0043 itself.
      admin_actions: { Row: AdminAction; Insert: Partial<AdminAction>; Update: Partial<AdminAction>; Relationships: [] };
      platform_settings: { Row: PlatformSetting; Insert: Partial<PlatformSetting>; Update: Partial<PlatformSetting>; Relationships: [] };
      legal_holds: { Row: LegalHold; Insert: Partial<LegalHold>; Update: Partial<LegalHold>; Relationships: [] };
      upload_ledger: { Row: { id: string; user_id: string; chat_id: string; path: string; mime_type: string; size_bytes: number; created_at: string }; Insert: Partial<{ id: string; user_id: string; chat_id: string; path: string; mime_type: string; size_bytes: number; created_at: string }>; Update: Partial<{ id: string; user_id: string; chat_id: string; path: string; mime_type: string; size_bytes: number; created_at: string }>; Relationships: [] };
      upload_rate_log: { Row: { user_id: string; uploaded_at: string }; Insert: Partial<{ user_id: string; uploaded_at: string }>; Update: Partial<{ user_id: string; uploaded_at: string }>; Relationships: [] };
      calls: { Row: { id: string; caller_id: string; callee_id: string; call_type: "voice" | "video"; status: "ringing" | "accepted" | "declined" | "missed" | "ended"; started_at: string; answered_at: string | null; ended_at: string | null }; Insert: Partial<{ id: string; caller_id: string; callee_id: string; call_type: "voice" | "video"; status: "ringing" | "accepted" | "declined" | "missed" | "ended"; started_at: string; answered_at: string | null; ended_at: string | null }>; Update: Partial<{ id: string; caller_id: string; callee_id: string; call_type: "voice" | "video"; status: "ringing" | "accepted" | "declined" | "missed" | "ended"; started_at: string; answered_at: string | null; ended_at: string | null }>; Relationships: [] };
      notifications: { Row: AppNotification; Insert: Partial<AppNotification>; Update: Partial<AppNotification>; Relationships: [] };
      // Phase 2 — admin (migration 0039).
      user_warnings: { Row: UserWarning; Insert: Partial<UserWarning>; Update: Partial<UserWarning>; Relationships: [] };
      admin_rate_log: { Row: { user_id: string; created_at: string }; Insert: Partial<{ user_id: string; created_at: string }>; Update: Partial<{ user_id: string; created_at: string }>; Relationships: [] };
      // Phase 4 — safety & reports (migrations 0041–0042)
      reports: { Row: Report; Insert: Partial<Report>; Update: Partial<Report>; Relationships: [] };
      report_evidence: { Row: ReportEvidence; Insert: Partial<ReportEvidence>; Update: Partial<ReportEvidence>; Relationships: [] };
      appeals: { Row: Appeal; Insert: Partial<Appeal>; Update: Partial<Appeal>; Relationships: [] };
      report_notes: { Row: ReportNote; Insert: Partial<ReportNote>; Update: Partial<ReportNote>; Relationships: [] };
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
      // Migration 0048 — the change screen's check: same answer as
      // is_username_available, except a name the caller gave up
      // within the 14-day hold reads as available (theirs to take back).
      is_username_available_for_me: { Args: { p_username: string }; Returns: boolean };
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
      // Phase 2 — admin (migration 0039). All return a jsonb envelope
      // { ok: true, ... } / { ok: false, error_code, message }.
      // admin_home_counts is typed with the Phase 5 block below (the
      // Phase 5 worker added it first; Phase 5 redefines it in 0043
      // to add the pending counts). admin_get_user_reports (Phase 4,
      // 0041) is likewise already typed below — the user detail page
      // calls it and degrades gracefully until 0041 lands.
      log_admin_action: { Args: { p_admin: string; p_action: string; p_target_user?: string | null; p_target_resource?: string | null; p_reason?: string | null; p_previous?: unknown | null; p_new?: unknown | null }; Returns: string };
      get_platform_setting: { Args: { p_key: string; p_default: unknown }; Returns: unknown };
      // COORDINATOR FIX (2026-12-07): narrow maintenance-mode read for the
      // middleware (migration 0043). The middleware must not call
      // get_platform_setting (ungranted to clients by design).
      get_maintenance_mode: { Args: Record<string, never>; Returns: boolean };
      check_admin_rate_limit: { Args: { p_user: string }; Returns: boolean };
      admin_signups_by_day: { Args: { p_days: number; p_tz: string }; Returns: Record<string, unknown> };
      admin_storage_stats: { Args: Record<string, never>; Returns: Record<string, unknown> };
      admin_health_check: { Args: Record<string, never>; Returns: Record<string, unknown> };
      admin_list_users: { Args: { p_query?: string | null; p_status?: string | null; p_cursor?: string | null; p_limit?: number | null }; Returns: Record<string, unknown> };
      admin_get_user: { Args: { p_user_id: string }; Returns: Record<string, unknown> };
      admin_search_user_by_email: { Args: { p_email: string }; Returns: Record<string, unknown> };
      admin_warn_user: { Args: { p_user_id: string; p_reason: string }; Returns: Record<string, unknown> };
      admin_suspend_user: { Args: { p_user_id: string; p_reason: string }; Returns: Record<string, unknown> };
      admin_ban_user: { Args: { p_user_id: string; p_reason: string }; Returns: Record<string, unknown> };
      admin_unban_user: { Args: { p_user_id: string; p_reason: string }; Returns: Record<string, unknown> };
      admin_revoke_user_sessions: { Args: { p_user_id: string; p_reason: string }; Returns: Record<string, unknown> };
      // Phase 5 — audit & settings (migration 0043).
      admin_get_setting: { Args: { p_key: string }; Returns: unknown };
      admin_set_setting: { Args: { p_key: string; p_value: unknown }; Returns: unknown };
      admin_list_audit_log: {
        Args: {
          p_admin_id?: string | null;
          p_action?: string | null;
          p_target_user_id?: string | null;
          p_from?: string | null;
          p_to?: string | null;
          p_cursor?: string | null;
          p_limit?: number;
        };
        Returns: AdminAction[];
      };
      admin_set_legal_hold: { Args: { p_table_name: string; p_row_id: string; p_reason: string }; Returns: string };
      admin_release_legal_hold: { Args: { p_hold_id: string }; Returns: boolean };
      admin_list_legal_holds: { Args: Record<string, never>; Returns: LegalHold[] };
      admin_list_admins: { Args: Record<string, never>; Returns: { user_id: string; role: string; granted_at: string }[] };
      get_verification_policy: { Args: Record<string, never>; Returns: { evidence_list: string[]; review_sla_days: number } };
      admin_home_counts: { Args: { p_tz?: string }; Returns: Record<string, unknown> };
      retention_paused: { Args: Record<string, never>; Returns: boolean };
      row_under_legal_hold: { Args: { p_table_name: string; p_row_id: string }; Returns: boolean };
      prune_security_events: { Args: Record<string, never>; Returns: number };
      prune_admin_actions: { Args: Record<string, never>; Returns: number };
      prune_reports: { Args: Record<string, never>; Returns: number };
      prune_verification_requests: { Args: Record<string, never>; Returns: number };
      prune_user_warnings: { Args: Record<string, never>; Returns: number };
      prune_appeals: { Args: Record<string, never>; Returns: number };
      list_expired_evidence: { Args: Record<string, never>; Returns: ExpiredEvidenceRow[] };
      can_upload_file: { Args: { p_limit?: number }; Returns: boolean };
      // Phase 3 — verification (migration 0040).
      request_verification: { Args: { p_badge_id: string; p_note?: string | null }; Returns: string };
      add_verification_evidence: { Args: { p_request_id: string; p_storage_path: string }; Returns: string };
      admin_list_verification_requests: {
        Args: { p_status?: string | null; p_cursor?: string | null; p_limit?: number };
        Returns: AdminVerificationQueueItem[];
      };
      admin_decide_verification: { Args: { p_request_id: string; p_decision: string; p_reason?: string | null }; Returns: string };
      admin_revoke_badge: { Args: { p_user_id: string; p_badge_id: string; p_reason: string }; Returns: string };
      // Migration 0044 — company-only verification. Direct grant /
      // revoke (personal path, no request) and the account-category
      // switch the owner uses to mark an account as business.
      admin_grant_verified_direct: { Args: { p_user_id: string; p_reason: string }; Returns: string };
      admin_revoke_verified_direct: { Args: { p_user_id: string; p_reason: string }; Returns: string };
      admin_set_account_category: { Args: { p_user_id: string; p_category: string }; Returns: string };
      // Phase 4 — reports (migration 0041). The entry above was typed
      // by Phase 3 so the verification queue could call it before
      // 0041 landed; it is built now, and UserReportSummary carries
      // the resolution too (see the interface). The rest of the
      // Phase 4 RPCs are typed below. List RPCs return one jsonb
      // object per row; detail/count RPCs return one jsonb object.
      // The services cast the results to the matching Admin* types.
      admin_get_user_reports: { Args: { p_user_id: string }; Returns: UserReportSummary[] };
      submit_report: { Args: { p_target_user_id?: string | null; p_target_message_id?: string | null; p_category: string; p_reason: string; p_attach_message?: boolean }; Returns: string };
      admin_list_reports: { Args: { p_status?: string | null; p_priority?: string | null; p_cursor?: string | null; p_limit?: number | null }; Returns: AdminReportRow[] };
      admin_get_report: { Args: { p_report_id: string }; Returns: AdminReportDetail };
      admin_resolve_report: { Args: { p_report_id: string; p_resolution: string; p_reason: string }; Returns: string };
      admin_add_case_note: { Args: { p_report_id: string; p_note: string }; Returns: string };
      appeal_report_decision: { Args: { p_report_id: string; p_reason: string }; Returns: string };
      appeal_verification: { Args: { p_request_id: string; p_reason: string }; Returns: string };
      admin_list_appeals: { Args: { p_status?: string | null; p_cursor?: string | null; p_limit?: number | null }; Returns: AdminAppealRow[] };
      admin_decide_appeal: { Args: { p_appeal_id: string; p_decision: string; p_reason: string }; Returns: string };
      // Phase 4 — safety (migration 0042).
      admin_list_security_events: { Args: { p_type?: string | null; p_severity?: string | null; p_status?: string | null; p_user_id?: string | null; p_from?: string | null; p_to?: string | null; p_cursor?: string | null; p_limit?: number | null }; Returns: AdminSecurityEventRow[] };
      admin_set_event_status: { Args: { p_event_id: string; p_status: string; p_action_taken?: string | null }; Returns: string };
      admin_security_counts: { Args: { p_days?: number | null }; Returns: SafetyCounts };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

// ─── Notifications ────────────────────────────────────────────────────────

export type NotificationType = "message" | "spark_request" | "spark_accepted" | "mention" | "verification" | "warning" | "report_update" | "verification_update" | "appeal_update" | "account_status";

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
export type SecurityEventType =
  | "send_blocked"
  | "rate_limit_hit"
  | "call_refused"
  | "login_failed"
  | "spark_refused"
  | "login_pattern_suspicious"
  | "account_creation_spike"
  | "session_anomaly"
  | "bot_like_activity"
  | "password_reset_suspicious"
  | "admin_access_attempt"
  | "policy_violation_repeat"
  | "upload_failed"
  | "call_abuse"
  | "admin_rate_limit"
  | "call_signal_refused";

export type SecurityEventSeverity = "informational" | "low" | "medium" | "high" | "critical";
export type SecurityEventStatus = "new" | "investigating" | "resolved" | "false_positive";

export interface SecurityEvent {
  id: string;
  user_id: string | null;
  event_type: SecurityEventType;
  details: Record<string, unknown> | null;
  created_at: string;
  // Migration 0042 — severity (assigned by the logging code),
  // source (rpc | middleware | client | cron | layout), triage
  // status, and what was done about it.
  severity: SecurityEventSeverity;
  source: string | null;
  status: SecurityEventStatus;
  action_taken: string | null;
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

export type BadgeId = "blue_verified" | "business_gold" | "premium_diamond" | "official_spark";

// ─── Sparks Control — audit log, platform settings, legal holds (Phase 5) ───
// Migration 0043. admin_actions + platform_settings are Phase 2's
// tables (migration 0039 — not present yet when 0043 was written;
// 0043 builds ON them and must be applied after 0039). legal_holds
// is Phase 5's own table (INV-3 §5). The audit log is append-only:
// no UPDATE/DELETE policy for any client, a trigger raises on
// tampering, and the only deleter is the retention job (2 years).
export interface AdminAction {
  id: string;
  admin_id: string;
  action: string;
  target_user_id: string | null;
  target_resource: string | null;
  reason: string | null;
  previous_state: Record<string, unknown> | null;
  new_state: Record<string, unknown> | null;
  created_at: string;
}

export interface PlatformSetting {
  key: string;
  value: unknown;
  updated_by: string | null;
  updated_at: string;
}

// ─── Sparks Control — user warnings (Phase 2) ───────────────────────────────
// Migration 0039. A warning is a record + a notification to the user;
// it changes no permission. acknowledged_at is set when the user taps
// "I understand" (a future RPC; no client UPDATE policy exists yet).
export interface UserWarning {
  id: string;
  user_id: string;
  warned_by: string | null;
  reason: string;
  created_at: string;
  acknowledged_at: string | null;
}

export interface LegalHold {
  id: string;
  table_name: string;
  row_id: string;
  reason: string;
  set_by: string;
  set_at: string;
  released_at: string | null;
  released_by: string | null;
}

/** One row returned by list_expired_evidence() (migration 0043). */
export interface ExpiredEvidenceRow {
  evidence_kind: "report" | "verification";
  evidence_id: string;
  bucket: string | null;
  storage_path: string | null;
}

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

// ─── Phase 4 — safety & reports (migrations 0041–0042) ─────────────────────
// reports + report_evidence + appeals + report_notes (0041); the
// security_events extension — severity, source, triage status,
// action_taken, and the 10 new event types (0042). The admin never
// sees chat history: admin_get_report returns ONLY the voluntarily
// submitted evidence copy. No automatic punishment exists anywhere —
// every punishment is a human admin decision with a reason.
export type ReportCategory = "spam" | "harassment" | "impersonation" | "threat" | "scam" | "other";
export type ReportStatus = "open" | "investigating" | "resolved" | "dismissed";
export type ReportPriority = "low" | "medium" | "high" | "critical";
export type ReportResolution = "dismissed" | "warned" | "suspended" | "banned";
export type AppealType = "suspension" | "ban" | "verification_decline" | "report_decision";
export type AppealStatus = "open" | "upheld" | "rejected";

export interface Report {
  id: string;
  reporter_id: string | null;
  target_user_id: string | null;
  target_message_id: string | null;
  category: ReportCategory;
  reason: string;
  status: ReportStatus;
  priority: ReportPriority;
  assigned_to: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution: ReportResolution | null;
  resolution_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReportEvidence {
  id: string;
  report_id: string;
  evidence_type: "message_text" | "image" | "other";
  content_text: string | null;
  storage_path: string | null;
  submitted_at: string;
}

export interface ReportNote {
  id: string;
  report_id: string;
  author_id: string;
  author_username?: string | null;
  note: string;
  created_at: string;
}

export interface Appeal {
  id: string;
  user_id: string;
  appeal_type: AppealType;
  related_id: string | null;
  reason: string;
  status: AppealStatus;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  created_at: string;
}

/** One row of the moderation queue (admin_list_reports). Usernames only — never evidence content. */
export interface AdminReportRow {
  id: string;
  category: ReportCategory;
  priority: ReportPriority;
  status: ReportStatus;
  reporter_username: string | null;
  target_username: string | null;
  created_at: string;
}

export interface AdminReportTargetHistory {
  upheld_reports_count: number;
  warnings_count: number;
  account_status: string | null;
  reports: Array<{
    id: string;
    category: ReportCategory;
    status: ReportStatus;
    resolution: ReportResolution | null;
    created_at: string;
  }>;
}

/** One case (admin_get_report): report + submitted evidence copy ONLY + target history + notes. */
export interface AdminReportDetail {
  report: Report & { reporter_username: string | null; target_username: string | null };
  evidence: ReportEvidence[];
  target_history: AdminReportTargetHistory;
  notes: ReportNote[];
}

/** One row of the appeals queue (admin_list_appeals), with its linked case summarised. */
export interface AdminAppealRow {
  id: string;
  appeal_type: AppealType;
  status: AppealStatus;
  reason: string;
  user_id: string;
  username: string | null;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  case:
    | { kind: "report"; report_id: string; category: ReportCategory; resolution: ReportResolution | null; target_username: string | null }
    | { kind: "verification"; request_id: string; badge_id: string; request_status: string }
    | null;
}

/** A user's report history for the user detail page (admin_get_user_reports).
 * The RPC returns UserReportSummary rows; the service counts the upheld
 * ones (resolution warned/suspended/banned) from those rows. */
export interface AdminUserReports {
  user_id: string;
  upheld_reports_count: number;
  reports: UserReportSummary[];
}

/** One row of the Safety event list (admin_list_security_events). */
export interface AdminSecurityEventRow {
  id: string;
  event_type: SecurityEventType;
  severity: SecurityEventSeverity;
  status: SecurityEventStatus;
  user_id: string | null;
  details: Record<string, unknown> | null;
  source: string | null;
  created_at: string;
  action_taken: string | null;
}

/** Safety dashboard counts (admin_security_counts). Day boundaries are UTC. */
export interface SafetyCounts {
  days: number;
  events_today: number;
  critical_open_count: number;
  top_types: Array<{ event_type: SecurityEventType; count: number }>;
  by_type_day: Array<{ day: string; event_type: SecurityEventType; count: number }>;
}

// ─── Sparks Control — verification requests & evidence (Phase 3) ──────────
// Migration 0040. The evidence list and review SLA are D3-approved
// (owner, 2026-12-07) and live in lib/verification-policy.ts — one
// place, so Phase 5 can swap the source to platform_settings.
// Premium Diamond has NO request/decide/revoke path anywhere: it is
// never granted manually (approved decision 7).
export type VerificationRequestStatus = "pending" | "more_evidence" | "approved" | "declined";

export type VerificationDecision = "approved" | "declined" | "more_evidence";

export interface VerificationRequest {
  id: string;
  user_id: string;
  badge_id: BadgeId;
  status: VerificationRequestStatus;
  evidence_note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface VerificationEvidence {
  id: string;
  request_id: string;
  storage_path: string;
  uploaded_at: string;
}

/** One earlier decision on the same user, shown in the admin queue. */
export interface VerificationPriorDecision {
  id: string;
  badge_id: string;
  status: VerificationRequestStatus;
  decided_at: string | null;
  decision_reason: string | null;
}

/**
 * One row of admin_list_verification_requests (migration 0040).
 * evidence_paths are bucket paths only — never file contents; the
 * admin opens a file through a short-expiry signed URL.
 */
export interface AdminVerificationQueueItem {
  request_id: string;
  user_id: string;
  badge_id: string;
  status: VerificationRequestStatus;
  evidence_note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  created_at: string;
  updated_at: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  user_created_at: string;
  // Migration 0044 — the requester's account type. Every request is
  // business by construction (request_verification refuses personal
  // accounts); the queue shows it explicitly.
  account_category: string;
  evidence_paths: string[];
  prior_decisions: VerificationPriorDecision[];
}

/**
 * Minimal report summary for the verification queue (Phase 4,
 * migration 0041 — not built yet). The queue shows the count and the
 * categories; it never shows message content.
 */
export interface UserReportSummary {
  id: string;
  category: string;
  status: string;
  // Phase 4 extension (allowed by the note above): the resolution, so
  // the caller can count upheld reports (warned/suspended/banned).
  resolution: string | null;
  created_at: string;
}
