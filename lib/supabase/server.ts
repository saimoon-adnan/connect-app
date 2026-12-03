// Campus server extras: chat channels, pinned post, join questions and events.
// Kept in its own file so it never conflicts with lib/supabase/data.ts.
import { createClient } from "./client";

function fallbackAvatar(name: string) {
  const letters = name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join("") || "C";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="50" fill="#3a3b40"/><text x="50" y="57" text-anchor="middle" dominant-baseline="middle" font-family="Arial" font-size="32" font-weight="700" fill="#fff">${letters}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function one<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

// ---------------------------------------------------------------- channels
export type ServerChannel = { id: string; name: string; kind: "general" | "announcements" | "custom"; adminOnly: boolean };
export type ChannelMessage = { id: string; body: string; createdAt: string; senderId: string; senderName: string; senderAvatar: string };

export async function fetchServerChannels(groupId: string): Promise<ServerChannel[]> {
  const { data, error } = await createClient()
    .from("group_channels")
    .select("id, name, kind, admin_only, position")
    .eq("group_id", groupId)
    .order("position", { ascending: true });
  if (error) throw error;
  return (data ?? []).map(row => ({ id: row.id as string, name: row.name as string, kind: row.kind as ServerChannel["kind"], adminOnly: Boolean(row.admin_only) }));
}

export async function createServerChannel(groupId: string, name: string, adminOnly: boolean): Promise<string> {
  const { data, error } = await createClient().rpc("create_group_channel", { target_group: groupId, channel_name: name, only_admins: adminOnly });
  if (error) throw error;
  return String(data);
}

export async function deleteServerChannel(channelId: string) {
  const { error } = await createClient().rpc("delete_group_channel", { target_channel: channelId });
  if (error) throw error;
}

export async function fetchChannelMessages(groupId: string, channelId: string, limit = 100): Promise<ChannelMessage[]> {
  const { data, error } = await createClient()
    .from("group_messages")
    .select("id, body, created_at, sender_id, sender:profiles(id, display_name, avatar_url)")
    .eq("group_id", groupId)
    .eq("channel_id", channelId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  type Row = { id: string; body: string; created_at: string; sender_id: string; sender: unknown };
  return ((data ?? []) as unknown as Row[]).reverse().map(row => {
    const sender = one(row.sender as { display_name: string | null; avatar_url: string | null } | { display_name: string | null; avatar_url: string | null }[] | null);
    const name = sender?.display_name ?? "CONNECT member";
    return { id: row.id, body: row.body, createdAt: row.created_at, senderId: row.sender_id, senderName: name, senderAvatar: sender?.avatar_url ?? fallbackAvatar(name) };
  });
}

export async function sendChannelMessage(groupId: string, channelId: string, senderId: string, body: string) {
  const { error } = await createClient().from("group_messages").insert({ group_id: groupId, channel_id: channelId, sender_id: senderId, body });
  if (error) throw error;
}

// ---------------------------------------------------------------- extras (join questions, pinned post)
export type ServerExtras = { joinQuestions: string[]; pinnedPostId: string | null };

export async function fetchServerExtras(groupId: string): Promise<ServerExtras> {
  const { data, error } = await createClient().from("groups").select("join_questions, pinned_post_id").eq("id", groupId).maybeSingle();
  if (error || !data) return { joinQuestions: [], pinnedPostId: null };
  return {
    joinQuestions: Array.isArray(data.join_questions) ? (data.join_questions as string[]).filter(item => typeof item === "string" && item.trim()) : [],
    pinnedPostId: (data.pinned_post_id as string | null) ?? null,
  };
}

export async function updateServerJoinQuestions(groupId: string, questions: string[]) {
  const clean = questions.map(item => item.trim().slice(0, 100)).filter(Boolean).slice(0, 2);
  const { error } = await createClient().from("groups").update({ join_questions: clean }).eq("id", groupId);
  if (error) throw error;
}

export async function setServerPinnedPost(groupId: string, postId: string | null) {
  const { error } = await createClient().rpc("set_group_pinned_post", { target_group: groupId, target_post: postId });
  if (error) throw error;
}

export type PostPreview = { id: string; body: string; imageUrl: string | null; createdAt: string; authorName: string; authorAvatar: string };

export async function fetchPostPreview(postId: string): Promise<PostPreview | null> {
  const { data, error } = await createClient()
    .from("posts")
    .select("id, body, image_url, created_at, author:profiles!posts_author_id_fkey(display_name, avatar_url)")
    .eq("id", postId)
    .maybeSingle();
  if (error || !data) return null;
  const author = one(data.author as { display_name: string | null; avatar_url: string | null } | { display_name: string | null; avatar_url: string | null }[] | null);
  const name = author?.display_name ?? "CONNECT member";
  return { id: data.id as string, body: data.body as string, imageUrl: (data.image_url as string | null) ?? null, createdAt: data.created_at as string, authorName: name, authorAvatar: author?.avatar_url ?? fallbackAvatar(name) };
}

export async function requestJoinWithAnswers(groupId: string, answers: { q: string; a: string }[]): Promise<"joined" | "pending"> {
  const { data, error } = await createClient().rpc("request_join_with_answers", { target_group: groupId, answers });
  if (error) throw error;
  return data === "pending" ? "pending" : "joined";
}

export async function fetchJoinRequestAnswers(groupId: string): Promise<Record<string, { q: string; a: string }[]>> {
  const { data, error } = await createClient().from("group_join_requests").select("id, answers").eq("group_id", groupId).eq("status", "pending");
  if (error) return {};
  const map: Record<string, { q: string; a: string }[]> = {};
  for (const row of data ?? []) {
    if (Array.isArray(row.answers)) map[row.id as string] = (row.answers as { q?: string; a?: string }[]).map(item => ({ q: String(item.q ?? ""), a: String(item.a ?? "") })).filter(item => item.a);
  }
  return map;
}

// ---------------------------------------------------------------- events
export type ServerEvent = { id: string; title: string; description: string; location: string; startsAt: string; going: number; iGo: boolean; createdBy: string | null };

export async function fetchServerEvents(groupId: string, profileId: string | null): Promise<ServerEvent[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("events")
    .select("id, title, description, location, starts_at, created_by")
    .eq("group_id", groupId)
    .order("starts_at", { ascending: true })
    .limit(100);
  if (error) throw error;
  const rows = data ?? [];
  const ids = rows.map(row => row.id as string);
  const counts: Record<string, number> = {};
  const mine = new Set<string>();
  if (ids.length) {
    try {
      const { data: countRows } = await supabase.rpc("event_going_counts", { event_ids: ids });
      for (const row of (countRows ?? []) as { event_id: string; going: number | string }[]) counts[row.event_id] = Number(row.going);
    } catch {
      // counts stay at 0 if the function is missing
    }
    if (profileId) {
      const { data: mineRows } = await supabase.from("event_registrations").select("event_id").eq("profile_id", profileId).in("event_id", ids);
      for (const row of mineRows ?? []) mine.add(row.event_id as string);
    }
  }
  return rows.map(row => ({
    id: row.id as string,
    title: row.title as string,
    description: (row.description as string) ?? "",
    location: (row.location as string) ?? "",
    startsAt: row.starts_at as string,
    going: counts[row.id as string] ?? 0,
    iGo: mine.has(row.id as string),
    createdBy: (row.created_by as string | null) ?? null,
  }));
}

export async function createServerEvent(profileId: string, universityId: string, groupId: string, values: { title: string; description: string; location: string; startsAt: string }) {
  const { error } = await createClient().from("events").insert({
    created_by: profileId,
    university_id: universityId,
    group_id: groupId,
    title: values.title,
    description: values.description,
    location: values.location,
    starts_at: values.startsAt,
  });
  if (error) throw error;
}

export async function deleteServerEvent(eventId: string) {
  const { data, error } = await createClient().from("events").delete().eq("id", eventId).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("You are not allowed to delete this event.");
}

export async function setEventGoing(eventId: string, profileId: string, going: boolean) {
  const supabase = createClient();
  const result = going
    ? await supabase.from("event_registrations").insert({ event_id: eventId, profile_id: profileId })
    : await supabase.from("event_registrations").delete().eq("event_id", eventId).eq("profile_id", profileId);
  if (result.error && !(going && result.error.code === "23505")) throw result.error;
}