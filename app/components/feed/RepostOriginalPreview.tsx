"use client";

import type { FeedPost } from "../../../data/mock";
import { PostMedia } from "./PostMedia";

export default function RepostOriginalPreview({
  post,
  onOpenPhoto,
}: {
  post: FeedPost;
  onOpenPhoto: (post: FeedPost) => void;
}) {
  return (
    <article className="repost-original-preview">
      <div className="repost-original-author">
        <img className="avatar sm" src={post.author.avatar} alt={post.author.name} loading="lazy" decoding="async" />
        <span>
          <b>{post.author.name}</b>
          <small>{post.author.role}{post.time ? " · " + post.time : ""}</small>
        </span>
      </div>
      {post.body && <p>{post.body}</p>}
      <PostMedia post={post} onOpen={onOpenPhoto} />
    </article>
  );
}