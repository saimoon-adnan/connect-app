import { FeedPost, Opportunity, Person, UniversityGroup } from "../../data/mock";
import { createClient } from "./client";

export const NUB_UNIVERSITY_ID = "00000000-0000-4000-8000-000000000001";

export type University = { id: string; name: string; slug: string; city: string };

export async function fetchUniversities(): Promise<University[]> {
  const { data, error } = await createClient().from("universities").select("id,name,slug,city").order("name");
  if (error) throw error;
  return data ?? [];
}

export type CampusStory = { id: string; authorId: string; imageUrl: string; createdAt: string; expiresAt: string; author: Person };

export async function fetchCampusStories(universityId = NUB_UNIVERSITY_ID): Promise<CampusStory[]> {
  const { data, error } = await createClient().from("stories")
    .select("id,author_id,image_url,created_at,expires_at,author:profiles!stories_author_id_fkey(id,display_name,headline,avatar_url,university:universities!profiles_university_id_fkey(id,name))")
    .eq("profiles.university_id", universityId)
    .gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).flatMap((row, index) => {
    const author = Array.isArray(row.author) ? row.author[0] : row.author;
    if (!author) return [];
    const university = Array.isArray(author.university) ? author.university[0] : author.university;
    return [{ id: row.id, authorId: row.author_id, imageUrl: row.image_url, createdAt: row.created_at, expiresAt: row.expires_at,
      author: { id: index + 1, profileId: author.id, universityId: university?.id, isRegistered: true, name: author.display_name, role: author.headline ?? "University member",
        school: university?.name ?? "Northern University Bangladesh", avatar: author.avatar_url ?? uniqueAvatarUrl(author.display_name, index) } }];
  });
}

export async function insertCampusStory(authorId: string, imageUrl: string) {
  const { error } = await createClient().from("stories").insert({ author_id: authorId, image_url: imageUrl });
  if (error) throw error;
}

export async function deleteCampusStory(storyId: string, imageUrl: string) {
  const supabase = createClient();
  const { error } = await supabase.from("stories").delete().eq("id", storyId);
  if (error) throw error;
  const marker = "/storage/v1/object/public/profile-media/";
  const objectPath = imageUrl.split(marker)[1];
  if (objectPath) await supabase.storage.from("profile-media").remove([decodeURIComponent(objectPath)]).catch(() => undefined);
}

function relativeTime(value: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function relationCount(value: unknown): number {
  if (!Array.isArray(value) || !value.length) return 0;
  const record = value[0] as { count?: number };
  return record.count ?? 0;
}

export async function fetchPosts(universityId?: string, groupId?: string, groupIds?: string[], postIds?: string[], includeRepostDetails = true): Promise<FeedPost[]> {
  if (groupIds && groupIds.length === 0) return [];
  if (postIds && postIds.length === 0) return [];
  const supabase = createClient();
  const build = (scopeGroups: boolean, includeImageUrls = true, includeHideLikeCount = true) => {
    // This query deliberately changes its selected columns for older deployed schemas.
    // Let the explicit FeedPostRow mapping below describe its result instead of asking
    // Supabase's generated select parser to expand every dynamic column combination.
    const postsTable = supabase.from("posts") as any;
    let request = postsTable
      .select(`
      id, body, image_url, ${includeImageUrls ? "image_urls," : ""}${includeHideLikeCount ? "hide_like_count," : ""}tag, created_at, university_id, repost_of,
      author:profiles!posts_author_id_fkey(
        id, auth_user_id, display_name, headline, avatar_url,
        university:universities!profiles_university_id_fkey(name)
      ),
      likes:post_likes(count),
      comments(count)
    `);
    if (postIds) request = request.in("id", postIds);
    else request = request.order("created_at", { ascending: false });
    if (!postIds) {
      if (universityId) request = request.eq("university_id", universityId);
      if (groupIds) request = request.in("group_id", groupIds);
      else if (scopeGroups) request = groupId ? request.eq("group_id", groupId) : request.is("group_id", null);
    }
    return request;
  };
  let includeImageUrls = true;
  let includeHideLikeCount = true;
  const runBuild = async (scopeGroups: boolean) => {
    let result = await build(scopeGroups, includeImageUrls, includeHideLikeCount);
    for (let attempt = 0; result.error && attempt < 3; attempt += 1) {
      if (includeHideLikeCount && /hide_like_count/i.test(result.error.message)) includeHideLikeCount = false;
      else if (includeImageUrls && /image_urls/i.test(result.error.message)) includeImageUrls = false;
      else break;
      result = await build(scopeGroups, includeImageUrls, includeHideLikeCount);
    }
    return result;
  };
  let { data, error } = await runBuild(true);
  if (error && !groupId && !groupIds && !postIds) ({ data, error } = await runBuild(false));
  if (error) throw error;

  // Supabase's select parser cannot infer this interpolated select string's
  // nested result type. Keep the runtime query unchanged and describe its row shape here.
  type Related<T> = T | T[] | null;
  type FeedPostRow = {
    id: string;
    body: string;
    image_url: string | null;
    image_urls?: string[] | null;
    hide_like_count?: boolean | null;
    tag: string;
    created_at: string;
    university_id: string | null;
    repost_of: string | null;
    author: Related<{
      id: string;
      auth_user_id: string | null;
      display_name: string;
      headline: string | null;
      avatar_url: string | null;
      university: Related<{ name: string }>;
    }>;
    likes: unknown;
    comments: unknown;
  };
  const rows = (data ?? []) as unknown as FeedPostRow[];
  const repostSourceByPostId = new Map(rows.map((row) => [String(row.id), row.repost_of]));
  let mapped: FeedPost[] = rows.map((row, index) => {
    const authorRow = Array.isArray(row.author) ? row.author[0] : row.author;
    const universityRow = authorRow
      ? Array.isArray(authorRow.university)
        ? authorRow.university[0]
        : authorRow.university
      : null;
    const author: Person = {
      id: index + 1,
      profileId: authorRow?.id,
      isRegistered: Boolean(authorRow?.auth_user_id),
      name: authorRow?.display_name ?? "CONNECT member",
      role: authorRow?.headline ?? "University community member",
      school: universityRow?.name ?? "CONNECT community",
      avatar: authorRow?.avatar_url ?? uniqueAvatarUrl(authorRow?.display_name ?? "CONNECT member", index),
    };
    return {
      id: row.id,
      author,
      time: relativeTime(row.created_at),
      body: row.body,
      image: row.image_urls?.[0] ?? row.image_url ?? "",
      images: Array.isArray(row.image_urls) && row.image_urls.length ? row.image_urls : row.image_url ? [row.image_url] : [],
      likes: relationCount(row.likes),
      comments: relationCount(row.comments),
      tag: row.tag,
      university: row.university_id ?? undefined,
      hideLikeCount: Boolean(row.hide_like_count),
      repostOf: undefined,
    };
  });

  if (postIds) {
    // Sort to match requested order
    const orderMap = new Map(postIds.map((id, index) => [id, index]));
    mapped = mapped.sort((a, b) => (orderMap.get(String(a.id)) ?? 0) - (orderMap.get(String(b.id)) ?? 0));
  }

  if (groupIds && mapped.length) {
    // Server feed: label each post with the name of the server it belongs to.
    const [{ data: links }, { data: serverRows }] = await Promise.all([
      supabase.from("posts").select("id, group_id").in("id", mapped.map((post) => String(post.id))),
      supabase.from("groups").select("id, name").in("id", groupIds),
    ]);
    const serverNames = new Map((serverRows ?? []).map((row) => [row.id as string, row.name as string]));
    const serverOf = new Map((links ?? []).map((row) => [row.id as string, (row.group_id as string | null) ?? ""]));
    mapped = mapped.map((post) => ({ ...post, tag: serverNames.get(serverOf.get(String(post.id)) ?? "") ?? post.tag }));
  }

  if (includeRepostDetails) {
    const originals = [...new Set(rows.map((row) => row.repost_of).filter((id): id is string => Boolean(id)))];
    if (originals.length) {
      const sourcePosts = await fetchPosts(undefined, undefined, undefined, originals, false);
      const sourceById = new Map(sourcePosts.map((post) => [String(post.id), post]));
      mapped = mapped.map((post) => {
        const originalId = repostSourceByPostId.get(String(post.id)) ?? null;
        return originalId && sourceById.has(originalId) ? { ...post, repostOf: sourceById.get(originalId) } : post;
      });
    }
  }

  return mapped;
}

export async function repostPost(postId: string, caption = ""): Promise<string> {
  const { data, error } = await createClient().rpc("repost_post", { target_post: postId, caption_text: caption });
  if (error) throw error;
  return String(data);
}

export async function fetchFeedHiddenProfileIds(viewerId: string): Promise<string[]> {
  const { data, error } = await createClient()
    .from("feed_hidden_profiles")
    .select("hidden_profile_id")
    .eq("viewer_id", viewerId);
  if (error) throw error;
  return (data ?? []).map((row) => row.hidden_profile_id as string);
}

export async function hideProfileFromFeed(viewerId: string, profileId: string) {
  const { error } = await createClient().from("feed_hidden_profiles").insert({ viewer_id: viewerId, hidden_profile_id: profileId });
  if (error && error.code !== "23505") throw error;
}

export type PublicProfile = { person: Person; posts: FeedPost[] };

export async function fetchPublicProfile(profileId: string): Promise<PublicProfile> {
  const supabase = createClient();
  const { data: profile, error: profileError } = await supabase.from("profiles")
    .select("id,auth_user_id,display_name,headline,bio,avatar_url,cover_url,university:universities!profiles_university_id_fkey(name)")
    .eq("id", profileId).single();
  if (profileError) throw profileError;
  const university = Array.isArray(profile.university) ? profile.university[0] : profile.university;
  const person: Person = { id: 0, profileId: profile.id, name: profile.display_name, role: profile.headline ?? "University member",
    school: university?.name ?? "CONNECT", avatar: profile.avatar_url ?? uniqueAvatarUrl(profile.display_name, 0),
    coverUrl: profile.cover_url ?? undefined, bio: profile.bio ?? "", isRegistered: Boolean(profile.auth_user_id) };
  let postsResult: any = await supabase.from("posts")
    .select("id,body,image_url,image_urls,hide_like_count,tag,created_at,university_id,likes:post_likes(count),comments(count)")
    .eq("author_id", profileId).order("created_at", { ascending: false }).limit(20);
  if (postsResult.error && /hide_like_count/i.test(postsResult.error.message)) {
    postsResult = await supabase.from("posts")
      .select("id,body,image_url,image_urls,tag,created_at,university_id,likes:post_likes(count),comments(count)")
      .eq("author_id", profileId).order("created_at", { ascending: false }).limit(20);
  }
  const { data: postsData, error: postsError } = postsResult;
  if (postsError) throw postsError;
  type PublicProfilePostRow = { id: string; body: string; image_url: string | null; image_urls?: string[] | null; hide_like_count?: boolean | null; tag: string; created_at: string; university_id: string | null; likes: unknown; comments: unknown };
  const posts: FeedPost[] = (postsData ?? []).map((row: PublicProfilePostRow) => ({ id: row.id, author: person, time: relativeTime(row.created_at), body: row.body,
    image: row.image_urls?.[0] ?? row.image_url ?? "", images: Array.isArray(row.image_urls) && row.image_urls.length ? row.image_urls : row.image_url ? [row.image_url] : [],
    likes: relationCount(row.likes), comments: relationCount(row.comments), tag: row.tag, university: row.university_id ?? undefined, hideLikeCount: Boolean(row.hide_like_count) }));
  return { person, posts };
}

type GroupRow = { id: string; name: string; description: string; category: string; image_url: string | null; owner_id?: string | null; created_at?: string; icon_url?: string | null; rules?: string | null; join_mode?: string | null; members: unknown };

export async function fetchUniversityGroups(universityId = NUB_UNIVERSITY_ID): Promise<UniversityGroup[]> {
  const supabase = createClient();
  const base = "id, name, description, category, image_url, owner_id, created_at, members:group_members(count)";
  const query = (columns: string) => supabase.from("groups").select(columns).eq("university_id", universityId).in("visibility", ["public", "university"]).order("name");
  let result = await query(`${base}, icon_url, rules, join_mode`);
  if (result.error) result = await query(`${base}, icon_url, rules`);
  if (result.error) result = await query(base);
  if (result.error) throw result.error;

  const groupRows = (result.data ?? []) as unknown as GroupRow[];
  // Member lists can be private, so counts come from a function that every signed-in user may call.
  const counts: Record<string, number> = {};
  try {
    const { data: countRows, error: countError } = await supabase.rpc("group_member_counts", { group_ids: groupRows.map((group) => group.id) });
    if (!countError && Array.isArray(countRows)) for (const row of countRows as { group_id: string; member_count: number | string }[]) counts[row.group_id] = Number(row.member_count);
  } catch {
    // fall back to the embedded count below
  }

  return groupRows.map((group) => {
    const count = counts[group.id] ?? relationCount(group.members);
    return {
      id: group.id,
      name: group.name,
      description: group.description,
      category: group.category,
      image: group.image_url ?? "",
      members: `${count} ${count === 1 ? "member" : "members"}`,
      memberCount: count,
      iconUrl: group.icon_url ?? undefined,
      rules: group.rules ?? "",
      joinMode: group.join_mode === "approval" ? ("approval" as const) : ("open" as const),
      ownerId: group.owner_id ?? undefined,
      createdAt: group.created_at,
    };
  });
}

export async function insertUniversityGroup(profileId: string, name: string, description: string, category: string, universityId = NUB_UNIVERSITY_ID) {
  const supabase = createClient();
  const { data, error } = await supabase.from("groups").insert({ owner_id: profileId, university_id: universityId, name, description, category, visibility: "university" }).select("id").single();
  if (error) throw error;
  const { error: memberError } = await supabase.from("group_members").insert({ group_id: data.id, profile_id: profileId });
  if (memberError) throw memberError;
  return data.id as string;
}

export async function fetchUniversityPeople(universityId = NUB_UNIVERSITY_ID, excludeProfileId?: string): Promise<Person[]> {
  let request = createClient().from("profiles")
    .select("id,auth_user_id,display_name,headline,avatar_url,department,study_year,interests,university:universities!profiles_university_id_fkey(name)")
    .eq("university_id", universityId).not("auth_user_id", "is", null).order("display_name");
  if (excludeProfileId) request = request.neq("id", excludeProfileId);
  const { data, error } = await request;
  if (error) throw error;
  // Fetch the viewer's own matching signals separately because they are excluded from results.
  let viewerDepartment = "";
  let viewerInterests: string[] = [];
  if (excludeProfileId) {
    const { data: viewer, error: viewerError } = await createClient().from("profiles").select("department,interests").eq("id", excludeProfileId).maybeSingle();
    if (viewerError) throw viewerError;
    viewerDepartment = viewer?.department?.trim().toLowerCase() ?? "";
    viewerInterests = viewer?.interests ?? [];
  }
  return (data ?? []).map((row, index) => {
    const university = Array.isArray(row.university) ? row.university[0] : row.university;
    return { id: index + 1, profileId: row.id, isRegistered: true, name: row.display_name, role: row.headline ?? "University member",
      school: university?.name ?? "Northern University Bangladesh", avatar: row.avatar_url ?? uniqueAvatarUrl(row.display_name, index), tag: "Student",
      department: row.department ?? "", studyYear: row.study_year ?? "", interests: row.interests ?? [] };
  }).sort((a, b) => {
    const score = (person: Person) => Number(Boolean(viewerDepartment && person.department?.trim().toLowerCase() === viewerDepartment)) * 3
      + (person.interests ?? []).filter(item => viewerInterests.some(interest => interest.toLowerCase() === item.toLowerCase())).length;
    return score(b) - score(a) || a.name.localeCompare(b.name);
  });
}

export async function fetchFollowedProfileIds(profileId: string): Promise<string[]> {
  const { data, error } = await createClient().from("follows").select("followed_id").eq("follower_id", profileId);
  if (error) throw error;
  return (data ?? []).map(row => row.followed_id as string);
}

export async function setFollow(profileId: string, targetProfileId: string, following: boolean) {
  const result = following
    ? await createClient().from("follows").insert({ follower_id: profileId, followed_id: targetProfileId })
    : await createClient().from("follows").delete().eq("follower_id", profileId).eq("followed_id", targetProfileId);
  if (result.error && !(following && result.error.code === "23505")) throw result.error;
}

export async function sendConnectionRequest(senderId: string, recipientId: string) {
  const supabase = createClient();
  const { data: existing, error: existingError } = await supabase.from("connection_requests")
    .select("id,status").eq("sender_id", senderId).eq("recipient_id", recipientId).maybeSingle();
  if (existingError) throw existingError;
  if (existing) throw new Error(existing.status === "accepted" ? "You are already connected." : "A request has already been sent to this person.");
  const { data: incoming, error: incomingError } = await supabase.from("connection_requests")
    .select("id,status").eq("sender_id", recipientId).eq("recipient_id", senderId).maybeSingle();
  if (incomingError) throw incomingError;
  if (incoming?.status === "accepted") throw new Error("You are already connected.");
  if (incoming?.status === "pending") throw new Error("This person already sent you a request. Accept it from Notifications.");
  if (incoming) throw new Error("This person previously declined a request.");
  const { error } = await supabase.from("connection_requests").insert({ sender_id: senderId, recipient_id: recipientId });
  if (error) throw error;
}

export type ConnectionStatus = "pending_sent" | "pending_received" | "accepted" | "declined";
export type ConnectionStatusMap = Record<string, ConnectionStatus>;

export async function fetchConnectionStatuses(profileId: string): Promise<ConnectionStatusMap> {
  const supabase = createClient();
  const { data, error } = await supabase.from("connection_requests")
    .select("sender_id,recipient_id,status")
    .or(`sender_id.eq.${profileId},recipient_id.eq.${profileId}`);
  if (error) throw error;
  const map: ConnectionStatusMap = {};
  for (const row of data ?? []) {
    const otherId = row.sender_id === profileId ? row.recipient_id : row.sender_id;
    const status = row.status as ConnectionStatus;
    const previous = map[otherId];
    if (!previous) { map[otherId] = status; continue; }
    // Prefer the most informative state: an accepted connection beats a pending one, which beats a decline.
    if (status === "accepted" || previous === "accepted") map[otherId] = "accepted";
    else if (previous === "declined" && status !== "declined") map[otherId] = status;
  }
  return map;
}

export async function fetchConnectionCount(profileId: string): Promise<number> {
  const { data, error } = await createClient().rpc("get_connection_count", { target_profile_id: profileId });
  if (error) throw error;
  return Number(data ?? 0);
}

export async function fetchMyConnections(profileId: string): Promise<Person[]> {
  const supabase = createClient();
  const { data, error } = await supabase.from("connection_requests")
    .select("sender_id,recipient_id")
    .eq("status", "accepted")
    .or(`sender_id.eq.${profileId},recipient_id.eq.${profileId}`);
  if (error) throw error;
  const otherIds = Array.from(new Set((data ?? []).map(row => row.sender_id === profileId ? row.recipient_id : row.sender_id)));
  if (!otherIds.length) return [];
  const { data: profiles, error: profilesError } = await supabase.from("profiles")
    .select("id,display_name,headline,avatar_url,university:universities!profiles_university_id_fkey(name)")
    .in("id", otherIds);
  if (profilesError) throw profilesError;
  return (profiles ?? []).map((row, index) => {
    const university = Array.isArray(row.university) ? row.university[0] : row.university;
    return { id: index + 1, profileId: row.id, isRegistered: true, name: row.display_name, role: row.headline ?? "University member",
      school: university?.name ?? "CONNECT", avatar: row.avatar_url ?? uniqueAvatarUrl(row.display_name, index), tag: "Connected" };
  });
}

export async function removeConnection(profileId: string, otherProfileId: string) {
  const { data, error } = await createClient().from("connection_requests")
    .delete()
    .eq("status", "accepted")
    .or(`and(sender_id.eq.${profileId},recipient_id.eq.${otherProfileId}),and(sender_id.eq.${otherProfileId},recipient_id.eq.${profileId})`)
    .select("id");
  if (error) throw error;
  if (!data || data.length === 0) throw new Error("Could not remove connection");
}

export type ChatMessage = { id: string; body: string; created_at: string; sender_id: string };
export type ChatConversation = { id: string; person: Person; lastMessage: string; updated_at: string };

export async function fetchMyConversations(profileId: string): Promise<ChatConversation[]> {
  const supabase = createClient();
  const { data: memberships, error } = await supabase.from("conversation_members").select("conversation_id").eq("profile_id", profileId);
  if (error) throw error;
  const rows: ChatConversation[] = [];
  for (const membership of memberships ?? []) {
    const { data: members, error: memberError } = await supabase.from("conversation_members")
      .select("profile_id,profile:profiles!conversation_members_profile_id_fkey(id,display_name,headline,avatar_url,university:universities!profiles_university_id_fkey(name))")
      .eq("conversation_id", membership.conversation_id).neq("profile_id", profileId).limit(1);
    if (memberError) throw memberError;
    const member = members?.[0];
    if (!member) continue;
    const personRow = Array.isArray(member.profile) ? member.profile[0] : member.profile;
    if (!personRow) continue;
    const university = Array.isArray(personRow.university) ? personRow.university[0] : personRow.university;
    const { data: latest, error: latestError } = await supabase.from("messages").select("body,created_at")
      .eq("conversation_id", membership.conversation_id).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (latestError) throw latestError;
    rows.push({ id: membership.conversation_id, person: { id: rows.length + 1, profileId: personRow.id,
      name: personRow.display_name, role: personRow.headline ?? "University member", school: university?.name ?? "CONNECT", avatar: personRow.avatar_url ?? uniqueAvatarUrl(personRow.display_name, rows.length) },
      lastMessage: latest?.body ?? "Start a conversation", updated_at: latest?.created_at ?? "" });
  }
  return rows.sort((a,b)=>b.updated_at.localeCompare(a.updated_at));
}

export async function fetchConversationMessages(conversationId: string): Promise<ChatMessage[]> {
  const { data, error } = await createClient().from("messages").select("id,body,created_at,sender_id")
    .eq("conversation_id", conversationId).order("created_at");
  if (error) throw error;
  return data ?? [];
}

export async function createConversation(profileId: string, recipientId: string): Promise<string> {
  const supabase = createClient();
  const { data: conversation, error } = await supabase.from("conversations").insert({ created_by: profileId }).select("id").single();
  if (error) throw error;
  const { error: membersError } = await supabase.from("conversation_members").insert([
    { conversation_id: conversation.id, profile_id: profileId }, { conversation_id: conversation.id, profile_id: recipientId },
  ]);
  if (membersError) throw membersError;
  return conversation.id as string;
}

export async function insertMessage(conversationId: string, senderId: string, body: string) {
  const { error } = await createClient().from("messages").insert({ conversation_id: conversationId, sender_id: senderId, body });
  if (error) throw error;
}

export type OpportunityItem = Omit<Opportunity, "id"> & {
  id: string;
  createdBy: string | null;
  createdAt: string;
  applicationUrl: string | null;
  deadline: string | null;
  dbType: string;
  poster: Person | null;
  posterVerified: boolean;
  workMode: string | null;
  salary: string;
  duration: string;
  experienceLevel: string | null;
  skills: string[];
  isFilled: boolean;
};

// UI label -> value stored in opportunities.type (the table check constraint uses "Job").
export const OPPORTUNITY_TYPES = [
  { label: "Internship", db: "Internship" },
  { label: "Full-time", db: "Job" },
  { label: "Scholarship", db: "Scholarship" },
  { label: "Competition", db: "Competition" },
  { label: "Workshop", db: "Workshop" },
] as const;
export const WORK_MODES = ["Onsite", "Remote", "Hybrid"] as const;
export const EXPERIENCE_LEVELS = ["Entry level", "Mid level", "Senior"] as const;

export type OpportunityInput = {
  title: string;
  company: string;
  type: string;
  location: string;
  description: string;
  applicationUrl: string;
  deadline: string;
  workMode: string;
  experienceLevel: string;
  salary: string;
  duration: string;
  skills: string;
};

type OpportunityRow = {
  id: string;
  title: string;
  company: string;
  type: string;
  location: string;
  description: string;
  application_url: string | null;
  deadline: string | null;
  created_by: string | null;
  created_at: string;
  work_mode?: string | null;
  salary?: string | null;
  duration?: string | null;
  experience_level?: string | null;
  skills?: string[] | null;
  is_filled?: boolean | null;
  poster?: unknown;
};

const OPPORTUNITY_BASE_COLUMNS = "id, title, company, type, location, description, application_url, deadline, created_by, created_at";
const OPPORTUNITY_EXTRA_COLUMNS = "work_mode, salary, duration, experience_level, skills, is_filled";
const posterJoin = (verified: boolean) => `poster:profiles!created_by(id, display_name, headline, avatar_url${verified ? ", is_verified" : ""})`;

export async function fetchUniversityOpportunities(universityId = NUB_UNIVERSITY_ID): Promise<OpportunityItem[]> {
  const supabase = createClient();
  // Try the richest query first and step down, so the page still loads if a newer SQL file has not been run yet.
  const attempts = [
    `${OPPORTUNITY_BASE_COLUMNS}, ${OPPORTUNITY_EXTRA_COLUMNS}, ${posterJoin(true)}`,
    `${OPPORTUNITY_BASE_COLUMNS}, ${OPPORTUNITY_EXTRA_COLUMNS}, ${posterJoin(false)}`,
    `${OPPORTUNITY_BASE_COLUMNS}, ${posterJoin(false)}`,
    OPPORTUNITY_BASE_COLUMNS,
  ];
  let lastError: unknown = null;
  for (const columns of attempts) {
    const { data, error } = await supabase.from("opportunities").select(columns).eq("university_id", universityId).order("created_at", { ascending: false });
    if (error) { lastError = error; continue; }
    return ((data ?? []) as unknown as OpportunityRow[]).map((item, index) => {
      const raw = Array.isArray(item.poster) ? item.poster[0] : item.poster;
      const profile = raw as { id: string; display_name: string | null; headline: string | null; avatar_url: string | null; is_verified?: boolean | null } | null | undefined;
      const posterName = profile?.display_name ?? "CONNECT member";
      return {
        id: item.id,
        title: item.title,
        company: item.company,
        type: item.type === "Job" ? "Full-time" : item.type,
        dbType: item.type,
        location: item.location,
        detail: item.description,
        time: relativeTime(item.created_at),
        createdAt: item.created_at,
        createdBy: item.created_by,
        applicationUrl: item.application_url,
        deadline: item.deadline,
        workMode: item.work_mode ?? null,
        salary: item.salary ?? "",
        duration: item.duration ?? "",
        experienceLevel: item.experience_level ?? null,
        skills: item.skills ?? [],
        isFilled: Boolean(item.is_filled),
        posterVerified: Boolean(profile?.is_verified),
        poster: profile ? { id: index + 1, profileId: profile.id, isRegistered: true, name: posterName, role: profile.headline ?? "University member", school: "", avatar: profile.avatar_url ?? uniqueAvatarUrl(posterName, index) } : null,
      };
    });
  }
  throw lastError;
}

function parseSkills(value: string): string[] {
  const seen = new Set<string>();
  const skills: string[] = [];
  for (const raw of value.split(",")) {
    const skill = raw.trim().slice(0, 30);
    const key = skill.toLowerCase();
    if (skill && !seen.has(key)) { seen.add(key); skills.push(skill); }
    if (skills.length >= 10) break;
  }
  return skills;
}

function opportunityPayload(input: OpportunityInput) {
  const type = OPPORTUNITY_TYPES.find((option) => option.label === input.type)?.db ?? "Internship";
  const deadline = input.deadline ? new Date(`${input.deadline}T23:59:59`).toISOString() : null;
  return {
    title: input.title.trim(),
    company: input.company.trim(),
    type,
    location: input.location.trim(),
    description: input.description.trim(),
    application_url: input.applicationUrl.trim() || null,
    deadline,
    work_mode: input.workMode || null,
    experience_level: input.experienceLevel || null,
    salary: input.salary.trim(),
    duration: input.duration.trim(),
    skills: parseSkills(input.skills),
  };
}

export async function createOpportunity(profileId: string, universityId: string, input: OpportunityInput) {
  const { error } = await createClient().from("opportunities").insert({ ...opportunityPayload(input), created_by: profileId, university_id: universityId });
  if (error) throw error;
}

export async function updateOpportunity(opportunityId: string, input: OpportunityInput) {
  const { data, error } = await createClient().from("opportunities").update(opportunityPayload(input)).eq("id", opportunityId).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("This opportunity could not be updated. You can only edit opportunities you posted.");
}

export async function setOpportunityFilled(opportunityId: string, filled: boolean) {
  const { data, error } = await createClient().from("opportunities").update({ is_filled: filled }).eq("id", opportunityId).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("This opportunity could not be updated. You can only change opportunities you posted.");
}

export async function deleteOpportunity(opportunityId: string) {
  const { data, error } = await createClient().from("opportunities").delete().eq("id", opportunityId).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("This opportunity could not be deleted. Run 20261201000100_careers.sql in Supabase, then try again.");
}

export type EventRecord = {
  id: string;
  title: string;
  description: string;
  location: string;
  starts_at: string;
};

export async function fetchUniversityEvents(universityId = NUB_UNIVERSITY_ID): Promise<EventRecord[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("events")
    .select("id, title, description, location, starts_at")
    .eq("university_id", universityId)
    .gte("starts_at", new Date().toISOString())
    .order("starts_at");
  if (error) throw error;
  return data ?? [];
}

export async function insertPost(authorId: string, body: string, universityId = NUB_UNIVERSITY_ID, imageUrl?: string | string[], audience: "public" | "university" = "university", groupId?: string) {
  const imageUrls = Array.isArray(imageUrl) ? imageUrl : imageUrl ? [imageUrl] : [];
  const { data, error } = await createClient()
    .from("posts")
    .insert({ author_id: authorId, university_id: universityId, body, image_url: imageUrls[0] ?? null, image_urls: imageUrls, audience, tag: "Community", ...(groupId ? { group_id: groupId } : {}) })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

export async function updatePost(postId: string, body: string, imageUrls?: string[], hideLikeCount?: boolean) {
  const supabase = createClient();
  let previousImages: string[] = [];
  if (imageUrls) {
    let { data: post, error: readError } = await supabase.from("posts").select("image_url,image_urls").eq("id", postId).maybeSingle();
    if (readError && /image_urls/i.test(readError.message)) {
      const fallback = await supabase.from("posts").select("image_url").eq("id", postId).maybeSingle();
      post = fallback.data as typeof post;
      readError = fallback.error;
    }
    if (readError) throw readError;
    previousImages = [...new Set([post?.image_url, ...(post?.image_urls ?? [])].filter((url): url is string => typeof url === "string" && url.length > 0))];
  }
  const changes: Record<string, unknown> = {
    body,
    updated_at: new Date().toISOString(),
    ...(imageUrls ? { image_url: imageUrls[0] ?? null, image_urls: imageUrls } : {}),
    ...(hideLikeCount !== undefined ? { hide_like_count: hideLikeCount } : {}),
  };
  let { error } = await supabase.from("posts").update(changes).eq("id", postId);
  if (error && /hide_like_count/i.test(error.message) && hideLikeCount !== undefined) {
    delete changes.hide_like_count;
    ({ error } = await supabase.from("posts").update(changes).eq("id", postId));
  }
  if (error && /image_urls/i.test(error.message) && imageUrls) {
    delete changes.image_urls;
    ({ error } = await supabase.from("posts").update(changes).eq("id", postId));
  }
  if (error) throw error;
  if (imageUrls) {
    const { data: { user } } = await supabase.auth.getUser();
    const marker = "/storage/v1/object/public/profile-media/";
    const kept = new Set(imageUrls);
    const removedPaths = previousImages.filter(url => !kept.has(url) && url.includes(marker)).map(url => decodeURIComponent(url.split(marker)[1].split(/[?#]/)[0])).filter(path => !!user && path.startsWith(`${user.id}/posts/`));
    if (removedPaths.length) await supabase.storage.from("profile-media").remove(removedPaths).catch(() => undefined);
  }
}

export async function deletePost(postId: string) {
  const supabase = createClient();
  let { data: post } = await supabase.from("posts").select("image_url,image_urls").eq("id", postId).maybeSingle();
  if (!post) ({ data: post } = await supabase.from("posts").select("image_url").eq("id", postId).maybeSingle());
  const { error } = await supabase.from("posts").delete().eq("id", postId);
  if (error) throw error;
  const { data: { user } } = await supabase.auth.getUser();
  const marker = "/storage/v1/object/public/profile-media/";
  const imageUrls = [...new Set([post?.image_url, ...(post?.image_urls ?? [])].filter((url): url is string => typeof url === "string" && url.length > 0))];
  const objectPaths = imageUrls.filter(url => url.includes(marker)).map(url => decodeURIComponent(url.split(marker)[1].split(/[?#]/)[0])).filter(path => !!user && path.startsWith(`${user.id}/posts/`));
  if (objectPaths.length) await supabase.storage.from("profile-media").remove(objectPaths).catch(() => undefined);
}

export async function registerForEvent(eventId: string, profileId: string, registered: boolean) {
  const supabase = createClient();
  const result = registered
    ? await supabase.from("event_registrations").insert({ event_id: eventId, profile_id: profileId })
    : await supabase.from("event_registrations").delete().eq("event_id", eventId).eq("profile_id", profileId);
  if (result.error && !(registered && result.error.code === "23505")) throw result.error;
}

export async function fetchRegisteredEventIds(profileId: string): Promise<string[]> {
  const { data, error } = await createClient().from("event_registrations").select("event_id").eq("profile_id", profileId);
  if (error) throw error;
  return (data ?? []).map(row => row.event_id as string);
}

export async function applyForOpportunity(opportunityId: string, profileId: string) {
  const { error } = await createClient().from("opportunity_applications").insert({ opportunity_id: opportunityId, applicant_id: profileId });
  if (error && error.code !== "23505") throw error;
}

export async function fetchMyApplicationOpportunityIds(profileId: string): Promise<string[]> {
  const { data, error } = await createClient().from("opportunity_applications").select("opportunity_id").eq("applicant_id", profileId);
  if (error) throw error;
  return (data ?? []).map(row => row.opportunity_id as string);
}

export async function fetchMyApplicationStatuses(profileId: string): Promise<Record<string, string>> {
  const { data, error } = await createClient().from("opportunity_applications").select("opportunity_id, status").eq("applicant_id", profileId);
  if (error) throw error;
  const statuses: Record<string, string> = {};
  for (const row of data ?? []) statuses[row.opportunity_id as string] = row.status as string;
  return statuses;
}

export type ApplicationDraft = { coverNote: string; cv: File | null };
const CV_EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

export async function submitApplication(opportunityId: string, profileId: string, draft: ApplicationDraft) {
  const supabase = createClient();
  let cvPath: string | null = null;
  if (draft.cv) {
    const extension = CV_EXTENSIONS[draft.cv.type];
    if (!extension) throw new Error("Attach your CV as a PDF or Word file.");
    if (draft.cv.size > 5 * 1024 * 1024) throw new Error("Your CV must be 5 MB or smaller.");
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) throw userError ?? new Error("Your session expired.");
    cvPath = `${user.id}/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await supabase.storage.from("application-cvs").upload(cvPath, draft.cv, { contentType: draft.cv.type, upsert: false });
    if (uploadError) throw uploadError;
  }
  const row: Record<string, unknown> = { opportunity_id: opportunityId, applicant_id: profileId };
  if (draft.coverNote.trim()) row.cover_note = draft.coverNote.trim();
  if (cvPath && draft.cv) { row.cv_path = cvPath; row.cv_name = draft.cv.name.slice(0, 120); }
  const { error } = await supabase.from("opportunity_applications").insert(row);
  // 23505 = already applied. In that case the CV we just uploaded is not needed.
  if (error && cvPath) await supabase.storage.from("application-cvs").remove([cvPath]).catch(() => undefined);
  if (error && error.code !== "23505") throw error;
}

export async function withdrawApplication(opportunityId: string, profileId: string) {
  const supabase = createClient();
  const { data: existing } = await supabase.from("opportunity_applications").select("cv_path").eq("opportunity_id", opportunityId).eq("applicant_id", profileId).maybeSingle();
  const { error } = await supabase.from("opportunity_applications").delete().eq("opportunity_id", opportunityId).eq("applicant_id", profileId);
  if (error) throw error;
  const cvPath = (existing as { cv_path?: string | null } | null)?.cv_path;
  if (cvPath) await supabase.storage.from("application-cvs").remove([cvPath]).catch(() => undefined);
}

export async function getApplicationCvUrl(path: string): Promise<string> {
  const { data, error } = await createClient().storage.from("application-cvs").createSignedUrl(path, 300);
  if (error || !data?.signedUrl) throw error ?? new Error("Could not open this CV.");
  return data.signedUrl;
}

export type OpportunityApplicant = { id: string; profileId: string; name: string; headline: string; department: string; avatar: string; status: string; createdAt: string; coverNote: string; cvPath: string | null; cvName: string | null };

export async function fetchOpportunityApplicants(opportunityId: string): Promise<OpportunityApplicant[]> {
  const supabase = createClient();
  const profileJoin = "applicant:profiles!applicant_id(id, display_name, headline, avatar_url, department)";
  let result = await supabase.from("opportunity_applications").select(`id, status, created_at, cover_note, cv_path, cv_name, ${profileJoin}`).eq("opportunity_id", opportunityId).order("created_at", { ascending: false });
  if (result.error) result = await supabase.from("opportunity_applications").select(`id, status, created_at, ${profileJoin}`).eq("opportunity_id", opportunityId).order("created_at", { ascending: false }) as typeof result;
  if (result.error) throw result.error;
  type Row = { id: string; status: string; created_at: string; cover_note?: string | null; cv_path?: string | null; cv_name?: string | null; applicant: unknown };
  return ((result.data ?? []) as unknown as Row[]).flatMap((row, index) => {
    const raw = Array.isArray(row.applicant) ? row.applicant[0] : row.applicant;
    const profile = raw as { id: string; display_name: string | null; headline: string | null; avatar_url: string | null; department: string | null } | null;
    if (!profile) return [];
    const name = profile.display_name ?? "CONNECT member";
    return [{ id: row.id, profileId: profile.id, name, headline: profile.headline ?? "", department: profile.department ?? "", avatar: profile.avatar_url ?? uniqueAvatarUrl(name, index), status: row.status, createdAt: row.created_at, coverNote: row.cover_note ?? "", cvPath: row.cv_path ?? null, cvName: row.cv_name ?? null }];
  });
}

export async function fetchApplicationCounts(opportunityIds: string[]): Promise<Record<string, number>> {
  if (!opportunityIds.length) return {};
  const { data, error } = await createClient().from("opportunity_applications").select("opportunity_id").in("opportunity_id", opportunityIds);
  if (error) throw error;
  const counts: Record<string, number> = {};
  for (const row of data ?? []) counts[row.opportunity_id as string] = (counts[row.opportunity_id as string] ?? 0) + 1;
  return counts;
}

export async function setApplicationStatus(applicationId: string, status: string) {
  const { data, error } = await createClient().from("opportunity_applications").update({ status }).eq("id", applicationId).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("Could not update this application. Run 20261201000100_careers.sql in Supabase, then try again.");
}

export async function recordOpportunityView(opportunityId: string, profileId: string) {
  const { error } = await createClient().from("opportunity_views").insert({ opportunity_id: opportunityId, viewer_id: profileId });
  if (error && error.code !== "23505") throw error;
}

export async function fetchOpportunityViewCounts(opportunityIds: string[]): Promise<Record<string, number>> {
  if (!opportunityIds.length) return {};
  const { data, error } = await createClient().from("opportunity_views").select("opportunity_id").in("opportunity_id", opportunityIds);
  if (error) throw error;
  const counts: Record<string, number> = {};
  for (const row of data ?? []) counts[row.opportunity_id as string] = (counts[row.opportunity_id as string] ?? 0) + 1;
  return counts;
}

export type OpportunityAlert = { id: string; type: string | null; keyword: string | null; location: string | null; workMode: string | null };

export async function fetchMyAlerts(profileId: string): Promise<OpportunityAlert[]> {
  const { data, error } = await createClient().from("opportunity_alerts").select("id, type, keyword, location, work_mode").eq("profile_id", profileId).order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((row) => ({ id: row.id as string, type: row.type === "Job" ? "Full-time" : (row.type as string | null), keyword: row.keyword as string | null, location: row.location as string | null, workMode: row.work_mode as string | null }));
}

export async function createOpportunityAlert(profileId: string, criteria: { type?: string; keyword?: string; location?: string; workMode?: string }) {
  const dbType = OPPORTUNITY_TYPES.find((option) => option.label === criteria.type)?.db ?? null;
  const { error } = await createClient().from("opportunity_alerts").insert({
    profile_id: profileId,
    type: dbType,
    keyword: criteria.keyword?.trim().slice(0, 60) || null,
    location: criteria.location?.trim().slice(0, 60) || null,
    work_mode: criteria.workMode || null,
  });
  if (error) throw error;
}

export async function deleteOpportunityAlert(alertId: string) {
  const { error } = await createClient().from("opportunity_alerts").delete().eq("id", alertId);
  if (error) throw error;
}

export async function fetchMySkills(profileId: string): Promise<string[]> {
  const { data } = await createClient().from("profiles").select("skills, interests").eq("id", profileId).maybeSingle();
  const row = data as { skills?: string[] | null; interests?: string[] | null } | null;
  return [...(row?.skills ?? []), ...(row?.interests ?? [])].map((skill) => skill.trim()).filter(Boolean);
}

export async function fetchReferralCandidates(universityId: string, company: string, excludeProfileId: string | null): Promise<Person[]> {
  const term = company.replace(/[%,()*\\"']/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  if (term.length < 2) return [];
  const { data, error } = await createClient()
    .from("profiles")
    .select("id, display_name, headline, avatar_url, department, member_type")
    .eq("university_id", universityId)
    .or(`headline.ilike.*${term}*,bio.ilike.*${term}*`)
    .limit(30);
  if (error) throw error;
  type Row = { id: string; display_name: string | null; headline: string | null; avatar_url: string | null; department: string | null; member_type: string | null };
  return ((data ?? []) as Row[])
    .filter((row) => row.id !== excludeProfileId)
    .sort((a, b) => Number(b.member_type === "alumni") - Number(a.member_type === "alumni"))
    .slice(0, 12)
    .map((row, index) => {
      const name = row.display_name ?? "CONNECT member";
      const alumni = row.member_type === "alumni";
      return { id: index + 1, profileId: row.id, isRegistered: true, name, role: row.headline || (alumni ? "Alumni" : "University member"), school: "", avatar: row.avatar_url ?? uniqueAvatarUrl(name, index), tag: alumni ? "Alumni" : "Student", department: row.department ?? "" };
    });
}

export async function sendMyDeadlineReminders() {
  await createClient().rpc("send_my_deadline_reminders");
}

export type CommentReaction = { profileId: string; key: string; person: Person };
export type PostComment = { id: string; body: string; created_at: string; parent_comment_id: string | null; reactions: CommentReaction[]; my_reaction: string | null; author: Person };

export async function fetchPostComments(postId: string, viewerId?: string): Promise<PostComment[]> {
  const { data, error } = await createClient()
    .from("comments")
    .select("id, parent_comment_id, body, created_at, author:profiles!comments_author_id_fkey(id, display_name, headline, avatar_url), comment_likes(profile_id,reaction_key)")
    .eq("post_id", postId)
    .order("created_at");
  if (error) throw error;
  const rows = data ?? [];
  const reactionRows = rows.flatMap((row) => (row.comment_likes ?? []) as { profile_id: string; reaction_key: string }[]);
  const profileIds = [...new Set(reactionRows.map((reaction) => reaction.profile_id))];
  const profileMap = new Map<string, { id: string; display_name: string; headline: string | null; avatar_url: string | null }>();
  if (profileIds.length) {
    const { data: profiles, error: profilesError } = await createClient()
      .from("profiles").select("id, display_name, headline, avatar_url").in("id", profileIds);
    if (profilesError) throw profilesError;
    (profiles ?? []).forEach((profile) => profileMap.set(profile.id, profile));
  }
  return rows.map((row, index) => {
    const author = Array.isArray(row.author) ? row.author[0] : row.author;
    const name = author?.display_name ?? "CONNECT member";
    const reactions = ((row.comment_likes ?? []) as { profile_id: string; reaction_key: string }[]).flatMap((reaction, reactionIndex) => {
      const profile = profileMap.get(reaction.profile_id);
      if (!profile) return [];
      const reactionName = profile.display_name ?? "CONNECT member";
      return [{ profileId: profile.id, key: reaction.reaction_key, person: {
        id: index * 1000 + reactionIndex, profileId: profile.id, name: reactionName,
        role: profile.headline ?? "Community member", school: "CONNECT community",
        avatar: profile.avatar_url ?? uniqueAvatarUrl(reactionName, index * 1000 + reactionIndex),
      } }];
    });
    return { id: row.id, body: row.body, created_at: row.created_at, parent_comment_id: row.parent_comment_id ?? null,
      reactions, my_reaction: reactions.find((reaction) => reaction.profileId === viewerId)?.key ?? null,
      author: { id: index, profileId: author?.id, name, role: author?.headline ?? "Community member", school: "CONNECT community", avatar: author?.avatar_url ?? uniqueAvatarUrl(name, index) } };
  });
}

function uniqueAvatarUrl(name: string, seed: number) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "C";
  const tone = (seed * 37) % 28 + 32;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="50" fill="hsl(230 5% ${tone}%)"/><text x="50" y="57" text-anchor="middle" dominant-baseline="middle" font-family="Arial" font-size="32" font-weight="700" fill="#fff">${initials}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export async function insertComment(postId: string, body: string, parentCommentId: string | null = null, mentionedProfileIds: string[] = []) {
  const { error } = await createClient().rpc("create_comment", { target_post: postId, comment_body: body, parent_comment: parentCommentId, mentioned_profiles: mentionedProfileIds });
  if (error) throw error;
}

export async function setCommentReaction(commentId: string, profileId: string, reactionKey: string | null) {
  const supabase = createClient();
  const result = reactionKey
    ? await supabase.from("comment_likes").upsert({ comment_id: commentId, profile_id: profileId, reaction_key: reactionKey }, { onConflict: "comment_id,profile_id" })
    : await supabase.from("comment_likes").delete().eq("comment_id", commentId).eq("profile_id", profileId);
  if (result.error) throw result.error;
}

export type PostReactionDetail = { profileId: string; reaction: string; person: Person };

export async function fetchPostReactions(postId: string): Promise<PostReactionDetail[]> {
  const supabase = createClient();
  const { data, error } = await supabase.from("post_likes").select("profile_id,reaction,created_at")
    .eq("post_id", postId).order("created_at", { ascending: false });
  if (error) throw error;
  const rows = data ?? [];
  const ids = [...new Set(rows.map(row => row.profile_id as string))];
  if (!ids.length) return [];
  const { data: profiles, error: profilesError } = await supabase.from("profiles")
    .select("id,display_name,headline,avatar_url,university:universities!profiles_university_id_fkey(name)").in("id", ids);
  if (profilesError) throw profilesError;
  const byId = new Map((profiles ?? []).map(profile => [profile.id as string, profile]));
  return rows.flatMap((row, index) => {
    const profile = byId.get(row.profile_id as string);
    if (!profile) return [];
    const university = Array.isArray(profile.university) ? profile.university[0] : profile.university;
    const name = profile.display_name as string;
    return [{ profileId: profile.id as string, reaction: (row.reaction as string) || "like",
      person: { id: index, profileId: profile.id as string, name, role: (profile.headline as string | null) ?? "Community member",
        school: university?.name ?? "CONNECT", avatar: (profile.avatar_url as string | null) ?? uniqueAvatarUrl(name, index) } }];
  });
}

export async function setPostReaction(postId: string, profileId: string, reaction: string) {
  const { error } = await createClient().from("post_likes")
    .upsert({ post_id: postId, profile_id: profileId, reaction }, { onConflict: "post_id,profile_id" });
  if (error) throw error;
}
export async function setPostLike(postId: string, profileId: string, liked: boolean) {
  const supabase = createClient();
  const result = liked
    ? await supabase.from("post_likes").upsert({ post_id: postId, profile_id: profileId, reaction: "like" }, { onConflict: "post_id,profile_id" })
    : await supabase.from("post_likes").delete().eq("post_id", postId).eq("profile_id", profileId);
  if (result.error && !(liked && result.error.code === "23505")) throw result.error;
}

export async function fetchPostLikeIds(profileId: string): Promise<string[]> {
  const { data, error } = await createClient().from("post_likes").select("post_id").eq("profile_id", profileId);
  if (error) throw error;
  return (data ?? []).map((row) => row.post_id as string);
}

export async function setPostSaved(postId: string, profileId: string, saved: boolean) {
  const supabase = createClient();
  const result = saved
    ? await supabase.from("saved_posts").insert({ post_id: postId, profile_id: profileId })
    : await supabase.from("saved_posts").delete().eq("post_id", postId).eq("profile_id", profileId);
  if (result.error && !(saved && result.error.code === "23505")) throw result.error;
}

export async function fetchSavedPostIds(profileId: string): Promise<string[]> {
  const { data, error } = await createClient().from("saved_posts").select("post_id").eq("profile_id", profileId);
  if (error) throw error;
  return (data ?? []).map((row) => row.post_id as string);
}

export async function fetchGroupMembershipNames(profileId: string): Promise<string[]> {
  const { data, error } = await createClient()
    .from("group_members")
    .select("groups(name)")
    .eq("profile_id", profileId);
  if (error) throw error;
  return (data ?? []).map((row) => {
    const group = row.groups as unknown as { name: string } | { name: string }[] | null;
    return Array.isArray(group) ? group[0]?.name : group?.name;
  }).filter((name): name is string => Boolean(name));
}

export async function fetchSavedGroupIds(profileId: string): Promise<string[]> {
  const { data, error } = await createClient().from("saved_groups").select("group_id").eq("profile_id", profileId);
  if (error) throw error;
  return (data ?? []).map(row => row.group_id as string);
}

export async function setGroupSaved(groupId: string, profileId: string, saved: boolean) {
  const result = saved
    ? await createClient().from("saved_groups").insert({ group_id: groupId, profile_id: profileId })
    : await createClient().from("saved_groups").delete().eq("group_id", groupId).eq("profile_id", profileId);
  if (result.error && !(saved && result.error.code === "23505")) throw result.error;
}

export async function setGroupMembership(groupId: string, profileId: string, joined: boolean) {
  const supabase = createClient();
  const result = joined
    ? await supabase.from("group_members").insert({ group_id: groupId, profile_id: profileId })
    : await supabase.from("group_members").delete().eq("group_id", groupId).eq("profile_id", profileId);
  if (result.error && !(joined && result.error.code === "23505")) throw result.error;
}

export async function setOpportunitySaved(opportunityId: string, profileId: string, saved: boolean) {
  const supabase = createClient();
  const result = saved
    ? await supabase.from("saved_opportunities").insert({ opportunity_id: opportunityId, profile_id: profileId })
    : await supabase.from("saved_opportunities").delete().eq("opportunity_id", opportunityId).eq("profile_id", profileId);
  if (result.error && !(saved && result.error.code === "23505")) throw result.error;
}

export async function fetchSavedOpportunityIds(profileId: string): Promise<string[]> {
  const { data, error } = await createClient().from("saved_opportunities").select("opportunity_id").eq("profile_id", profileId);
  if (error) throw error;
  return (data ?? []).map((row) => row.opportunity_id as string);
}

export type ActivityNotification = { id: string; kind: string; body: string; read_at: string | null; created_at: string; actor: Person };

export async function fetchNotifications(profileId: string): Promise<ActivityNotification[]> {
  const { data, error } = await createClient().from("notifications")
    .select("id,kind,body,read_at,created_at,actor:profiles!notifications_actor_id_fkey(id,display_name,headline,avatar_url)")
    .eq("recipient_id", profileId).order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  return (data ?? []).map((row, index) => {
    const actor = Array.isArray(row.actor) ? row.actor[0] : row.actor;
    const name = actor?.display_name ?? "CONNECT";
    return { id: row.id, kind: row.kind, body: row.body, read_at: row.read_at, created_at: row.created_at,
      actor: { id: index, profileId: actor?.id, name, role: actor?.headline ?? "Community member", school: "CONNECT community", avatar: actor?.avatar_url ?? uniqueAvatarUrl(name, index) } };
  });
}

export async function respondToConnectionRequest(recipientId: string, senderId: string, accepted: boolean) {
  const { error } = await createClient().from("connection_requests")
    .update({ status: accepted ? "accepted" : "declined", updated_at: new Date().toISOString() })
    .eq("recipient_id", recipientId).eq("sender_id", senderId).eq("status", "pending");
  if (error) throw error;
}

export async function markNotificationsRead(profileId: string, ids?: string[]) {
  let query = createClient().from("notifications").update({ read_at: new Date().toISOString() }).eq("recipient_id", profileId).is("read_at", null);
  if (ids?.length) query = query.in("id", ids);
  const { error } = await query;
  if (error) throw error;
}

export async function fetchPostById(id: string): Promise<FeedPost | null> {
  const posts = await fetchPosts(undefined, undefined, undefined, [id]);
  return posts[0] ?? null;
}

export async function fetchSavedPosts(profileId: string): Promise<FeedPost[]> {
  const { data, error } = await createClient().from("saved_posts").select("post_id").eq("profile_id", profileId).order("created_at", { ascending: false });
  if (error) throw error;
  const postIds = (data ?? []).map(row => row.post_id as string);
  if (postIds.length === 0) return [];
  return fetchPosts(undefined, undefined, undefined, postIds);
}

export async function fetchBlockedProfiles(profileId: string) {
  const { data, error } = await createClient().from("user_blocks").select("blocked_id, profile:profiles!blocked_id(id, display_name, avatar_url, headline)").eq("blocker_id", profileId);
  if (error) throw error;
  return (data ?? []).map(row => {
    const profile = Array.isArray(row.profile) ? row.profile[0] : row.profile;
    return { profileId: row.blocked_id, name: profile?.display_name ?? "CONNECT member", avatar: profile?.avatar_url ?? uniqueAvatarUrl(profile?.display_name ?? "CONNECT member", 0), headline: profile?.headline };
  });
}

export async function blockUser(targetProfileId: string) {
  const { error } = await createClient().rpc("block_user", { target: targetProfileId });
  if (error) throw error;
}

export async function unblockUser(profileId: string, targetProfileId: string) {
  const { error } = await createClient().from("user_blocks").delete().eq("blocker_id", profileId).eq("blocked_id", targetProfileId);
  if (error) throw error;
}

export const REPORT_REASONS = [
  { key: "spam", label: "Spam" },
  { key: "harassment", label: "Harassment or bullying" },
  { key: "hate", label: "Hate or abusive content" },
  { key: "sexual", label: "Nudity or sexual content" },
  { key: "violence", label: "Violence or threats" },
  { key: "misinformation", label: "False information" },
  { key: "scam", label: "Scam or impersonation" },
  { key: "other", label: "Something else" }
];

export async function submitReport(args: { reporterId: string, targetType: string, targetId: string, reportedProfileId?: string | null, reason: string, details: string }) {
  const { error } = await createClient().from("reports").insert({
    reporter_id: args.reporterId,
    target_type: args.targetType,
    target_id: args.targetId,
    reported_profile_id: args.reportedProfileId ?? null,
    reason: args.reason,
    details: args.details
  });
  if (error && error.code !== "23505") throw error;
}

export async function deleteMyAccount() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (user) {
    try {
      const bucket = supabase.storage.from("profile-media");
      const removeTree = async (prefix: string) => {
        let offset = 0;
        let filesToDelete: string[] = [];
        while (true) {
          const { data, error } = await bucket.list(prefix, { limit: 1000, offset });
          if (error || !data || data.length === 0) break;
          for (const entry of data) {
            if (entry.id === null) {
              await removeTree(`${prefix}/${entry.name}`);
            } else {
              filesToDelete.push(`${prefix}/${entry.name}`);
            }
          }
          if (data.length < 1000) break;
          offset += 1000;
        }
        if (filesToDelete.length > 0) {
          for (let i = 0; i < filesToDelete.length; i += 100) {
            const batch = filesToDelete.slice(i, i + 100);
            await bucket.remove(batch).catch(() => undefined);
          }
        }
      };
      await removeTree(user.id);
    } catch {
      // ignore storage cleanup errors
    }
  }
  const { error: rpcError } = await supabase.rpc("delete_my_account");
  if (rpcError) throw rpcError;
  await supabase.auth.signOut().catch(() => undefined);
}

// ---------- Campus servers ----------
export type ServerMember = { profileId: string; name: string; headline: string; avatar: string; department: string; role: string; joinedAt: string };
export type ServerMessage = { id: string; body: string; createdAt: string; senderId: string; senderName: string; senderAvatar: string };

export async function uploadServerImage(file: File, kind: "icon" | "banner"): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("Choose a JPG, PNG or WebP image.");
  if (file.size > 5 * 1024 * 1024) throw new Error("Images must be 5 MB or smaller.");
  const supabase = createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) throw userError ?? new Error("Your session expired.");
  const path = `${user.id}/servers/${kind}-${crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage.from("profile-media").upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw error;
  return supabase.storage.from("profile-media").getPublicUrl(path).data.publicUrl;
}

export async function createServer(profileId: string, universityId: string, values: { name: string; description: string; category: string; rules?: string; iconUrl?: string; imageUrl?: string; joinMode?: "open" | "approval" }) {
  const supabase = createClient();
  const row: Record<string, unknown> = { owner_id: profileId, university_id: universityId, name: values.name, description: values.description, category: values.category, visibility: "university" };
  if (values.rules) row.rules = values.rules;
  if (values.joinMode === "approval") row.join_mode = "approval";
  if (values.iconUrl) row.icon_url = values.iconUrl;
  if (values.imageUrl) row.image_url = values.imageUrl;
  const { data, error } = await supabase.from("groups").insert(row).select("id").single();
  if (error) throw error;
  const { error: memberError } = await supabase.from("group_members").insert({ group_id: data.id, profile_id: profileId });
  if (memberError) throw memberError;
  return data.id as string;
}

export async function updateServer(groupId: string, values: { name: string; description: string; category: string; rules: string; iconUrl?: string; imageUrl?: string; joinMode?: "open" | "approval" }) {
  const row: Record<string, unknown> = { name: values.name, description: values.description, category: values.category, rules: values.rules };
  if (values.joinMode) row.join_mode = values.joinMode;
  if (values.iconUrl) row.icon_url = values.iconUrl;
  if (values.imageUrl) row.image_url = values.imageUrl;
  const { error } = await createClient().from("groups").update(row).eq("id", groupId);
  if (error) throw error;
}

export async function fetchMyGroupIds(profileId: string): Promise<string[]> {
  const { data, error } = await createClient().from("group_members").select("group_id").eq("profile_id", profileId);
  if (error) throw error;
  return (data ?? []).map((row) => row.group_id as string);
}

export async function fetchGroupMembers(groupId: string): Promise<ServerMember[]> {
  const { data, error } = await createClient()
    .from("group_members")
    .select("role, joined_at, profile:profiles(id, display_name, headline, avatar_url, department)")
    .eq("group_id", groupId)
    .order("joined_at", { ascending: true });
  if (error) throw error;
  type Row = { role: string; joined_at: string; profile: unknown };
  return ((data ?? []) as unknown as Row[]).flatMap((row, index) => {
    const raw = Array.isArray(row.profile) ? row.profile[0] : row.profile;
    const profile = raw as { id: string; display_name: string | null; headline: string | null; avatar_url: string | null; department: string | null } | null;
    if (!profile) return [];
    const name = profile.display_name ?? "CONNECT member";
    return [{ profileId: profile.id, name, headline: profile.headline ?? "", avatar: profile.avatar_url ?? uniqueAvatarUrl(name, index), department: profile.department ?? "", role: row.role, joinedAt: row.joined_at }];
  });
}

export async function fetchGroupMessages(groupId: string, limit = 100): Promise<ServerMessage[]> {
  const { data, error } = await createClient()
    .from("group_messages")
    .select("id, body, created_at, sender_id, sender:profiles(id, display_name, avatar_url)")
    .eq("group_id", groupId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  type Row = { id: string; body: string; created_at: string; sender_id: string; sender: unknown };
  return ((data ?? []) as unknown as Row[]).reverse().map((row, index) => {
    const raw = Array.isArray(row.sender) ? row.sender[0] : row.sender;
    const sender = raw as { display_name: string | null; avatar_url: string | null } | null;
    const name = sender?.display_name ?? "CONNECT member";
    return { id: row.id, body: row.body, createdAt: row.created_at, senderId: row.sender_id, senderName: name, senderAvatar: sender?.avatar_url ?? uniqueAvatarUrl(name, index) };
  });
}

export async function sendGroupMessage(groupId: string, senderId: string, body: string) {
  const { error } = await createClient().from("group_messages").insert({ group_id: groupId, sender_id: senderId, body });
  if (error) throw error;
}

export async function deleteGroupMessage(messageId: string) {
  const { error } = await createClient().from("group_messages").delete().eq("id", messageId);
  if (error) throw error;
}

// ---------- Server administration ----------
export type JoinRequest = { id: string; profileId: string; name: string; headline: string; avatar: string; department: string; message: string; createdAt: string };

export async function deleteServer(groupId: string) {
  const { data, error } = await createClient().from("groups").delete().eq("id", groupId).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("You are not allowed to delete this server.");
}

export async function requestJoinServer(groupId: string, note = ""): Promise<"joined" | "pending"> {
  const { data, error } = await createClient().rpc("request_join_group", { target_group: groupId, note });
  if (error) throw error;
  return data === "pending" ? "pending" : "joined";
}

export async function cancelJoinRequest(groupId: string) {
  const { error } = await createClient().rpc("cancel_join_request", { target_group: groupId });
  if (error) throw error;
}

export async function fetchMyPendingRequestIds(profileId: string): Promise<string[]> {
  const { data, error } = await createClient().from("group_join_requests").select("group_id").eq("profile_id", profileId).eq("status", "pending");
  if (error) throw error;
  return (data ?? []).map((row) => row.group_id as string);
}

export async function fetchJoinRequests(groupId: string): Promise<JoinRequest[]> {
  const { data, error } = await createClient()
    .from("group_join_requests")
    .select("id, message, created_at, profile:profiles!profile_id(id, display_name, headline, avatar_url, department)")
    .eq("group_id", groupId)
    .eq("status", "pending")
    .order("created_at", { ascending: true });
  if (error) throw error;
  type Row = { id: string; message: string; created_at: string; profile: unknown };
  return ((data ?? []) as unknown as Row[]).flatMap((row, index) => {
    const raw = Array.isArray(row.profile) ? row.profile[0] : row.profile;
    const profile = raw as { id: string; display_name: string | null; headline: string | null; avatar_url: string | null; department: string | null } | null;
    if (!profile) return [];
    const name = profile.display_name ?? "CONNECT member";
    return [{ id: row.id, profileId: profile.id, name, headline: profile.headline ?? "", avatar: profile.avatar_url ?? uniqueAvatarUrl(name, index), department: profile.department ?? "", message: row.message, createdAt: row.created_at }];
  });
}

export async function decideJoinRequest(requestId: string, approve: boolean) {
  const { error } = await createClient().rpc("decide_join_request", { request_id: requestId, approve });
  if (error) throw error;
}

export async function removeServerMember(groupId: string, profileId: string) {
  const { error } = await createClient().rpc("remove_group_member", { target_group: groupId, target_profile: profileId });
  if (error) throw error;
}

export async function setServerMemberRole(groupId: string, profileId: string, role: "member" | "moderator" | "admin") {
  const { error } = await createClient().rpc("set_group_member_role", { target_group: groupId, target_profile: profileId, new_role: role });
  if (error) throw error;
}

export async function transferServerOwnership(groupId: string, newOwnerId: string) {
  const { error } = await createClient().rpc("transfer_group_ownership", { target_group: groupId, new_owner: newOwnerId });
  if (error) throw error;
}
