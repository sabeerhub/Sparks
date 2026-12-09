"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Eye, Radio, CheckCheck, Keyboard, Diamond, UserCircle, UserPlus, Ban } from "lucide-react";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { StatusBar } from "@/components/layout/StatusBar";
import { Avatar } from "@/components/ui/Avatar";
import { SettingsHeader, SectionLabel, SettingsCard, RowIcon, RowDivider, ToggleRow } from "@/components/settings/settings-ui";
import { updateOwnProfile, getBlockedUsers, unblockUser } from "@/services/chat-service";
import { createClient } from "@/lib/supabase";
import type { Profile } from "@/types";

const supabase = createClient();

export default function PrivacySettingsPage() {
  const router = useRouter();
  const [userId, setUserId] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [blockedUsers, setBlockedUsers] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push("/login"); return; }
      setUserId(user.id);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase.from("profiles") as any).select("*").eq("id", user.id).maybeSingle();
      setProfile(data as Profile);

      const blocked = await getBlockedUsers();
      setBlockedUsers(blocked);
      setLoading(false);
    })();
  }, [router]);

  const updateField = async (patch: Partial<Profile>) => {
    if (!userId || !profile) return;
    setProfile({ ...profile, ...patch });
    await updateOwnProfile(userId, patch).catch(() => {
      setProfile(profile);
    });
  };

  const handleUnblock = async (blockedId: string) => {
    setBlockedUsers((prev) => prev.filter((u) => u.id !== blockedId));
    await unblockUser(blockedId).catch(() => {});
  };

  if (loading || !profile) {
    return (
      <ScreenContainer>
        <StatusBar />
        <div className="flex items-center justify-center h-full">
          <div className="w-6 h-6 rounded-full border-2 animate-spin" style={{ borderColor: "var(--color-gray-3)", borderTopColor: "var(--color-blue)" }} />
        </div>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <div className="app-surface flex flex-col h-full">
        <StatusBar />
        <SettingsHeader title="Privacy" />

        <div className="flex-1 overflow-y-auto px-4 pt-4 pb-8 space-y-6">
          <div>
            {/* F9 (0061): these four toggles are enforced server-side,
                not just stored — last seen / online status by
                get_visible_presence() + get_chat_list(), read receipts
                by mark_chat_read() + the message_receipts trigger and
                SELECT policy, typing by the typing_status trigger. */}
            <SectionLabel>Visibility</SectionLabel>
            <SettingsCard>
              <ToggleRow icon={Eye} label="Last Seen" desc="Let others see when you were last active" checked={profile.last_seen_visible} onChange={(v) => updateField({ last_seen_visible: v })} />
              <RowDivider />
              <ToggleRow icon={Radio} label="Online Status" desc="Show a green dot when you're online" checked={profile.online_status_visible} onChange={(v) => updateField({ online_status_visible: v })} />
              <RowDivider />
              <ToggleRow icon={CheckCheck} label="Read Receipts" desc="Let others see when you've read their messages" checked={profile.read_receipts_enabled} onChange={(v) => updateField({ read_receipts_enabled: v })} />
              <RowDivider />
              <ToggleRow icon={Keyboard} label="Typing Indicator" desc="Show others when you're typing" checked={profile.typing_indicator_enabled} onChange={(v) => updateField({ typing_indicator_enabled: v })} />
              <RowDivider />
              {/* Migration 0055 — Snapchat-like rule: the Sparks total on
                  your profile is a choice, not public by default to the
                  world. ON (default): accepted friends can see your total.
                  OFF: nobody but you sees it. Strangers never see it
                  either way (the server enforces that). The `?? true`
                  matches the migration default: before 0055 runs, the
                  column does not exist yet and the field reads undefined. */}
              <ToggleRow icon={Diamond} label="Show my Sparks count" desc="Accepted friends can see your Sparks total on your profile" checked={profile.show_sparks_count ?? true} onChange={(v) => updateField({ show_sparks_count: v })} />
            </SettingsCard>
          </div>

          <div>
            <SectionLabel>Access</SectionLabel>
            <SettingsCard>
              {/* F9 (0061): Profile Visibility is enforced server-side
                  by the profiles_visibility_restrictive policy
                  (can_view_profile). There is deliberately NO "Nobody"
                  option: it cannot be enforced without breaking chats
                  that already exist — the chat header, the
                  Spark-requests list, and read-by lists all need at
                  least the other person's name and photo — so offering
                  it would still be a toggle that lies. Rows previously
                  stored as 'nobody' were moved to 'sparks_only' by
                  the migration: the closest enforceable meaning, and
                  the one that keeps existing chats working. */}
              <SelectRow
                icon={UserCircle}
                label="Profile Visibility"
                value={profile.profile_visibility === "nobody" ? "sparks_only" : profile.profile_visibility}
                options={[
                  { value: "everyone", label: "Everyone" },
                  { value: "sparks_only", label: "Sparks Only" },
                ]}
                onChange={(v) => updateField({ profile_visibility: v as Profile["profile_visibility"] })}
              />
              <RowDivider />
              {/* F9 (0061): enforced server-side in send_spark_request()
                  — 'nobody' refuses new inbound requests. The auto-accept
                  still works when the other person already sent you a
                  pending request: answering it is not a new request. */}
              <SelectRow
                icon={UserPlus}
                label="Who Can Send Sparks"
                value={profile.who_can_spark}
                options={[
                  { value: "everyone", label: "Everyone" },
                  { value: "nobody", label: "Nobody" },
                ]}
                onChange={(v) => updateField({ who_can_spark: v as Profile["who_can_spark"] })}
              />
            </SettingsCard>
          </div>

          <div>
            <SectionLabel>Blocked Users</SectionLabel>
            <SettingsCard>
              {blockedUsers.length === 0 ? (
                <div className="flex items-center gap-3 px-4 py-5">
                  <RowIcon icon={Ban} tint="rgba(110,110,115,0.12)" color="var(--color-gray-1)" />
                  <div>
                    <div className="text-body font-medium">No blocked users</div>
                    <div className="text-caption mt-0.5" style={{ color: "var(--color-gray-1)" }}>People you block will appear here.</div>
                  </div>
                </div>
              ) : (
                blockedUsers.map((u, i) => (
                  <div key={u.id}>
                    {i > 0 && <RowDivider />}
                    <div className="flex items-center gap-3 px-4 py-3.5">
                      <Avatar name={u.full_name} src={u.avatar_url} size={44} />
                      <div className="flex-1 min-w-0">
                        <div className="text-body font-medium truncate">{u.full_name}</div>
                        <div className="text-caption truncate" style={{ color: "var(--color-gray-1)" }}>@{u.username}</div>
                      </div>
                      <button onClick={() => handleUnblock(u.id)} className="glass pressable px-3.5 py-1.5 rounded-full text-caption font-semibold flex-shrink-0" style={{ color: "var(--color-blue)" }}>
                        Unblock
                      </button>
                    </div>
                  </div>
                ))
              )}
            </SettingsCard>
          </div>
        </div>
      </div>
    </ScreenContainer>
  );
}

function SelectRow({
  icon: Icon, label, value, options, onChange,
}: {
  icon: import("lucide-react").LucideIcon; label: string; value: string;
  options: { value: string; label: string }[]; onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-4">
      <RowIcon icon={Icon} />
      <span className="flex-1 text-body font-medium">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="glass px-3 py-1.5 rounded-full text-body font-semibold outline-none text-right"
        style={{ color: "var(--color-blue)" }}
      >
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}
