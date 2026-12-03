"use client";

import { ChangeEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LoaderCircle, Plus, Trash2, X } from "lucide-react";
import { Person } from "../../data/mock";
import { createClient } from "../../lib/supabase/client";

type StoryItem = {
  id: string;
  authorId: string;
  imageUrl: string;
  createdAt: string;
  expiresAt: string;
  author: { name: string; avatar: string };
};

type StoryRow = {
  id: string;
  author_id: string;
  image_url: string;
  created_at: string;
  expires_at: string;
  author: { id?: string; display_name?: string; avatar_url?: string | null } | { id?: string; display_name?: string; avatar_url?: string | null }[] | null;
};

const STORAGE_MARKER = "/storage/v1/object/public/profile-media/";

function initialsAvatar(name: string, seed: number) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join("") || "C";
  const tone = (seed * 37) % 28 + 32;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="50" fill="hsl(230 5% ${tone}%)"/><text x="50" y="57" text-anchor="middle" dominant-baseline="middle" font-family="Arial" font-size="32" font-weight="700" fill="#fff">${initials}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

async function loadStories(universityId?: string | null): Promise<StoryItem[]> {
  const supabase = createClient();
  let request = supabase.from("stories")
    .select("id,author_id,image_url,created_at,expires_at,author:profiles!stories_author_id_fkey!inner(id,display_name,avatar_url,university_id)")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  if (universityId) request = request.eq("author.university_id", universityId);
  const { data, error } = await request;
  if (error) throw error;
  return ((data ?? []) as unknown as StoryRow[]).flatMap((row, index) => {
    const author = Array.isArray(row.author) ? row.author[0] : row.author;
    if (!author) return [];
    const name = author.display_name ?? "CONNECT member";
    return [{ id: row.id, authorId: row.author_id, imageUrl: row.image_url, createdAt: row.created_at, expiresAt: row.expires_at, author: { name, avatar: author.avatar_url ?? initialsAvatar(name, index) } }];
  });
}

export default function StoryRail({ profileId, account, authenticated, onNotice, universityId }: {
  profileId: string | null;
  account: Person;
  authenticated: boolean;
  onNotice: (message: string) => void;
  universityId?: string | null;
}) {
  const [stories, setStories] = useState<StoryItem[]>([]);
  const [selectedAuthor, setSelectedAuthor] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(true);
  const inputRef = useRef<HTMLInputElement>(null);

  async function refresh() {
    if (!authenticated) { setStories([]); setLoading(false); return; }
    try { setStories(await loadStories(universityId)); }
    catch { onNotice("Could not load campus stories. Run the stories migration first."); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 60_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileId, authenticated, universityId]);

  // one list per author, oldest first so the viewer plays them in order
  const groupedStories = useMemo(() => {
    const map = new Map<string, StoryItem[]>();
    for (const story of stories) map.set(story.authorId, [...(map.get(story.authorId) ?? []), story]);
    for (const rows of map.values()) rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return map;
  }, [stories]);
  const otherAuthors = [...groupedStories.entries()]
    .filter(([authorId]) => authorId !== profileId)
    .sort((a, b) => b[1][b[1].length - 1].createdAt.localeCompare(a[1][a[1].length - 1].createdAt));
  const ownStories = profileId ? groupedStories.get(profileId) ?? [] : [];
  const ownLatest = ownStories[ownStories.length - 1];
  const activeStories = selectedAuthor ? groupedStories.get(selectedAuthor) ?? [] : [];
  const activeStory = activeStories[selectedIndex];

  function pickImage() {
    if (!authenticated) { onNotice("Sign in to share a story."); return; }
    inputRef.current?.click();
  }

  async function uploadStory(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!authenticated || !profileId) { onNotice("Sign in to share a story."); return; }
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) { onNotice("Choose a JPG, PNG, WEBP, or GIF image."); return; }
    if (file.size > 5 * 1024 * 1024) { onNotice("Story images must be 5 MB or smaller."); return; }
    setUploading(true);
    try {
      const supabase = createClient();
      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if (userError || !user) throw userError ?? new Error("Please sign in again.");
      const ext = file.name.split(".").pop()?.toLowerCase() || "jpg";
      const path = `${user.id}/stories/${crypto.randomUUID()}.${ext}`;
      const { error: uploadError } = await supabase.storage.from("profile-media").upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw uploadError;
      const url = supabase.storage.from("profile-media").getPublicUrl(path).data.publicUrl;
      const { error: insertError } = await supabase.from("stories").insert({ author_id: profileId, image_url: url });
      if (insertError) throw insertError;
      await refresh();
      onNotice("Your story is live for 24 hours.");
    } catch (cause) {
      onNotice(cause instanceof Error ? cause.message : "Could not upload your story.");
    } finally { setUploading(false); }
  }

  async function removeStory() {
    if (!activeStory || activeStory.authorId !== profileId) return;
    try {
      const supabase = createClient();
      const { error } = await supabase.from("stories").delete().eq("id", activeStory.id);
      if (error) throw error;
      const objectPath = activeStory.imageUrl.split(STORAGE_MARKER)[1];
      if (objectPath) await supabase.storage.from("profile-media").remove([decodeURIComponent(objectPath)]).catch(() => undefined);
      const next = activeStories.filter(story => story.id !== activeStory.id);
      setStories(rows => rows.filter(story => story.id !== activeStory.id));
      if (next.length) setSelectedIndex(Math.min(selectedIndex, next.length - 1));
      else setSelectedAuthor(null);
      onNotice("Story deleted.");
    } catch { onNotice("Could not delete story."); }
  }

  function openAuthor(authorId: string) { setSelectedAuthor(authorId); setSelectedIndex(0); }
  function activate(event: KeyboardEvent<HTMLDivElement>, action: () => void) {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); }
  }

  return <>
    <section className="stories">
      <div className="stories-head"><b>University stories</b><span>{loading ? "Loading…" : "24 hours"}</span></div>
      <div className="story-rail">
        <div className="story-wrap">
          <div className={ownLatest ? "story-pill has-story" : "story-pill story-pill-add"} role="button" tabIndex={0}
            aria-label={ownLatest ? "View your story" : "Add a story"}
            onClick={() => ownLatest && profileId ? openAuthor(profileId) : pickImage()}
            onKeyDown={event => activate(event, () => ownLatest && profileId ? openAuthor(profileId) : pickImage())}>
            {ownLatest ? <img className="story-bg" src={ownLatest.imageUrl} alt="" loading="lazy" decoding="async"/> : <Plus className="story-add-icon" size={30}/>}
            <img className="story-avatar" src={account.avatar || initialsAvatar(account.name, 0)} alt=""/>
            <button type="button" className="story-plus" aria-label="Add a story" disabled={uploading}
              onClick={event => { event.stopPropagation(); pickImage(); }}>
              {uploading ? <LoaderCircle size={13}/> : <Plus size={13}/>}
            </button>
          </div>
          <span className="story-name">{ownLatest ? "Your story" : "Add story"}</span>
        </div>
        {otherAuthors.map(([authorId, rows]) => {
          const latest = rows[rows.length - 1];
          return <div className="story-wrap" key={authorId}>
            <div className="story-pill has-story" role="button" tabIndex={0} aria-label={`${rows[0].author.name}'s story`}
              onClick={() => openAuthor(authorId)} onKeyDown={event => activate(event, () => openAuthor(authorId))}>
              <img className="story-bg" src={latest.imageUrl} alt="" loading="lazy" decoding="async"/>
              <img className="story-avatar" src={rows[0].author.avatar} alt=""/>
            </div>
            <span className="story-name">{rows[0].author.name.split(" ")[0]}</span>
          </div>;
        })}
        {!loading && !otherAuthors.length && <span className="story-hint">No campus stories yet. Share the first one.</span>}
      </div>
      <input ref={inputRef} className="story-file-input" type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={uploadStory}/>
    </section>
    {activeStory && <div className="story-viewer-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setSelectedAuthor(null); }}>
      <section className="story-viewer" aria-label={`${activeStory.author.name}'s story`}>
        <div className="story-progress">{activeStories.map((story, index) => <i key={story.id} className={index <= selectedIndex ? "done" : ""}/>)}</div>
        <header><img src={activeStory.author.avatar} alt=""/><b>{activeStory.author.name}</b><small>{new Date(activeStory.createdAt).toLocaleString()}</small>
          {activeStory.authorId === profileId && <button aria-label="Delete story" onClick={removeStory}><Trash2 size={17}/></button>}
          <button aria-label="Close story" onClick={() => setSelectedAuthor(null)}><X size={19}/></button>
        </header>
        <img className="story-viewer-image" src={activeStory.imageUrl} alt={`${activeStory.author.name}'s campus story`}/>
        <button className="story-viewer-prev" aria-label="Previous story" disabled={selectedIndex === 0} onClick={() => setSelectedIndex(index => Math.max(0, index - 1))}><ChevronLeft/></button>
        <button className="story-viewer-next" aria-label="Next story" disabled={selectedIndex >= activeStories.length - 1} onClick={() => setSelectedIndex(index => Math.min(activeStories.length - 1, index + 1))}><ChevronRight/></button>
        <footer>Expires {new Date(activeStory.expiresAt).toLocaleString()}</footer>
      </section>
    </div>}
  </>;
}