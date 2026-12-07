"use client";

import { X } from "lucide-react";
import { useState } from "react";
import type { PostReactionDetail } from "../../../lib/supabase/data";
import styles from "./PostReactionDetails.module.css";

const REACTION_EMOJI: Record<string, string> = {
  like: "👍",
  love: "❤️",
  haha: "😂",
  wow: "😮",
  sad: "😢",
  angry: "😡",
};

export default function PostReactionDetails({
  reactions,
  loading,
  onClose,
  onProfile,
}: {
  reactions: PostReactionDetail[];
  loading: boolean;
  onClose: () => void;
  onProfile: (person: PostReactionDetail["person"]) => void;
}) {
  const [selectedReaction, setSelectedReaction] = useState<string | null>(null);
  const counts = reactions.reduce<Record<string, number>>((result, item) => {
    result[item.reaction] = (result[item.reaction] ?? 0) + 1;
    return result;
  }, {});
  const visibleReactions = selectedReaction
    ? reactions.filter(item => item.reaction === selectedReaction)
    : reactions;

  return (
    <div className={styles.backdrop} onMouseDown={event => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className={styles.dialog} role="dialog" aria-modal="true" aria-label="Post reactions">
        <header className={styles.header}>
          <div>
            <span className={styles.eyebrow}>POST ACTIVITY</span>
            <h2>Reactions <small>{loading ? "…" : reactions.length}</small></h2>
          </div>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Close reactions"><X size={20}/></button>
        </header>

        {!loading && reactions.length > 0 && (
          <div className={styles.summary} aria-label="Reaction totals">
            {Object.entries(counts).map(([key, count]) => (
              <button
                type="button"
                key={key}
                className={selectedReaction === key ? styles.selected : ""}
                aria-pressed={selectedReaction === key}
                aria-label={`Show ${key} reactions (${count})`}
                onClick={() => setSelectedReaction(current => current === key ? null : key)}
              >{REACTION_EMOJI[key] ?? "👍"} {count}</button>
            ))}
          </div>
        )}

        <div className={styles.people}>
          {loading ? <p className={styles.empty}>Loading reactions…</p> :
            visibleReactions.length === 0 ? <p className={styles.empty}>{selectedReaction ? `No ${selectedReaction} reactions.` : "No reactions yet."}</p> :
            visibleReactions.map(item => (
              <button type="button" className={styles.person} key={item.profileId} onClick={() => onProfile(item.person)}>
                <img src={item.person.avatar} alt="" loading="lazy" decoding="async"/>
                <span className={styles.copy}><b>{item.person.name}</b><small>{item.person.role}</small></span>
                <span className={styles.reaction} aria-label={item.reaction}>{REACTION_EMOJI[item.reaction] ?? "👍"}</span>
              </button>
            ))}
        </div>
      </section>
    </div>
  );
}
