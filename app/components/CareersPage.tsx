"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Bell, Bookmark, BriefcaseBusiness, CalendarClock, Check, Clock3, Eye, ExternalLink, Flag, Handshake, Mail, MapPin, Pencil, Plus, Search, Send, Share2, SlidersHorizontal, Trash2, Users, X } from "lucide-react";
import { Person } from "../../data/mock";
import MediaImage from "./MediaImage";
import {
  EXPERIENCE_LEVELS, NUB_UNIVERSITY_ID, OPPORTUNITY_TYPES, OpportunityAlert, OpportunityInput, OpportunityItem, WORK_MODES,
  createOpportunity, createOpportunityAlert, deleteOpportunity, deleteOpportunityAlert, fetchApplicationCounts, fetchMyAlerts, fetchMyApplicationStatuses,
  fetchMySkills, fetchOpportunityViewCounts, fetchSavedOpportunityIds, fetchUniversityOpportunities, insertPost, recordOpportunityView,
  sendMyDeadlineReminders, setOpportunityFilled, setOpportunitySaved, submitApplication, updateOpportunity, withdrawApplication,
} from "../../lib/supabase/data";
import { AlertsModal, ApplicantsModal, ApplyModal, Modal, OpportunityForm, ReferralModal, ReportModal, ShareModal, VerifiedBadge } from "./CareersModals";
import {
  STATUS_LABELS, STATUS_SHORT, byClosing, byMatch, byNewest, closedLabel, deadlineInfo, friendlyError, isClosed, matchedSkills, postedLabel, safeUrl,
} from "./careersUtil";

type Props = {
  authenticated: boolean;
  profileId: string | null;
  universityId: string | null;
  universityName: string;
  notify: (message: string) => void;
  onMessage: (person: Person) => void;
};

const VIEWS = ["All", "Saved", "Applied", "Posted by me"] as const;
type View = (typeof VIEWS)[number];
const VIEW_LABELS: Record<View, string> = { All: "All", Saved: "Saved", Applied: "Applied", "Posted by me": "My posts" };
type SortKey = "newest" | "closing" | "match";
const TYPE_FILTERS: string[] = ["All", ...OPPORTUNITY_TYPES.map(type => type.label)];

export default function CareersPage({ authenticated, profileId, universityId, universityName, notify, onMessage }: Props) {
  const campusId = universityId || NUB_UNIVERSITY_ID;
  const [items, setItems] = useState<OpportunityItem[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [applicantCounts, setApplicantCounts] = useState<Record<string, number>>({});
  const [viewCounts, setViewCounts] = useState<Record<string, number>>({});
  const [mySkills, setMySkills] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("All");
  const [workFilter, setWorkFilter] = useState("All");
  const [levelFilter, setLevelFilter] = useState("All");
  const [matchOnly, setMatchOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [view, setView] = useState<View>("All");
  const [sort, setSort] = useState<SortKey>("newest");
  const [showClosed, setShowClosed] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [form, setForm] = useState<{ itemId: string | null } | null>(null);
  const [applyId, setApplyId] = useState<string | null>(null);
  const [applicantsId, setApplicantsId] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [referralId, setReferralId] = useState<string | null>(null);
  const [shareId, setShareId] = useState<string | null>(null);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [alerts, setAlerts] = useState<OpportunityAlert[] | null>(null);
  const [alertBusy, setAlertBusy] = useState(false);
  const [busy, setBusy] = useState("");
  const viewedRef = useRef<Set<string>>(new Set());

  const fetchItems = useCallback(() => fetchUniversityOpportunities(universityId || undefined), [universityId]);

  useEffect(() => {
    let active = true;
    setItems(null);
    setLoadError("");
    fetchItems().then(rows => { if (active) setItems(rows); }).catch(cause => { if (active) setLoadError(friendlyError(cause, "Could not load opportunities.")); });
    return () => { active = false; };
  }, [fetchItems, reloadKey]);

  useEffect(() => {
    if (!profileId) { setSavedIds([]); setStatuses({}); setMySkills([]); return; }
    let active = true;
    fetchSavedOpportunityIds(profileId).then(ids => { if (active) setSavedIds(ids); }).catch(() => undefined);
    fetchMyApplicationStatuses(profileId).then(map => { if (active) setStatuses(map); }).catch(() => undefined);
    fetchMySkills(profileId).then(skills => { if (active) setMySkills(skills); }).catch(() => undefined);
    sendMyDeadlineReminders().catch(() => undefined);
    return () => { active = false; };
  }, [profileId]);

  useEffect(() => {
    if (!profileId || !items) return;
    const mine = items.filter(item => item.createdBy === profileId).map(item => item.id);
    if (!mine.length) { setApplicantCounts({}); setViewCounts({}); return; }
    let active = true;
    fetchApplicationCounts(mine).then(map => { if (active) setApplicantCounts(map); }).catch(() => undefined);
    fetchOpportunityViewCounts(mine).then(map => { if (active) setViewCounts(map); }).catch(() => undefined);
    return () => { active = false; };
  }, [items, profileId]);

  const owns = (item: OpportunityItem) => Boolean(profileId) && item.createdBy === profileId;
  const find = (id: string | null) => (id ? items?.find(item => item.id === id) ?? null : null);
  const detail = find(detailId);
  const applyItem = find(applyId);
  const applicantsItem = find(applicantsId);
  const reportItem = find(reportId);
  const referralItem = find(referralId);
  const shareItem = find(shareId);
  const formItem = find(form?.itemId ?? null);

  // Count a view once per person per posting (the poster does not count their own).
  useEffect(() => {
    if (!detail || !profileId || detail.createdBy === profileId || viewedRef.current.has(detail.id)) return;
    viewedRef.current.add(detail.id);
    recordOpportunityView(detail.id, profileId).catch(() => undefined);
  }, [detail, profileId]);

  const activeFilterCount = (workFilter !== "All" ? 1 : 0) + (levelFilter !== "All" ? 1 : 0) + (matchOnly ? 1 : 0);

  const tabCounts = useMemo(() => {
    const list = items ?? [];
    return {
      All: showClosed ? list.length : list.filter(item => !isClosed(item)).length,
      Saved: list.filter(item => savedIds.includes(item.id)).length,
      Applied: list.filter(item => item.id in statuses).length,
      "Posted by me": list.filter(item => Boolean(profileId) && item.createdBy === profileId).length,
    } as Record<View, number>;
  }, [items, savedIds, statuses, profileId, showClosed]);

  const filtered = useMemo(() => {
    if (!items) return [];
    const q = query.trim().toLowerCase();
    const rows = items.filter(item => {
      if (typeFilter !== "All" && item.type !== typeFilter) return false;
      if (workFilter !== "All" && item.workMode !== workFilter) return false;
      if (levelFilter !== "All" && item.experienceLevel !== levelFilter) return false;
      if (matchOnly && matchedSkills(item, mySkills).length === 0) return false;
      if (q && !`${item.title} ${item.company} ${item.location} ${item.type} ${item.detail} ${item.skills.join(" ")}`.toLowerCase().includes(q)) return false;
      if (view === "Saved") return savedIds.includes(item.id);
      if (view === "Applied") return item.id in statuses;
      if (view === "Posted by me") return Boolean(profileId) && item.createdBy === profileId;
      return showClosed || !isClosed(item);
    });
    return rows.sort(sort === "closing" ? byClosing : sort === "match" ? byMatch(mySkills) : byNewest);
  }, [items, query, typeFilter, workFilter, levelFilter, matchOnly, mySkills, view, sort, showClosed, savedIds, statuses, profileId]);

  const closingSaved = useMemo(
    () => (items ?? []).filter(item => savedIds.includes(item.id) && !isClosed(item) && (deadlineInfo(item.deadline).days ?? 99) <= 3),
    [items, savedIds],
  );

  const refresh = async () => { try { setItems(await fetchItems()); } catch { /* keep current list */ } };

  const toggleSave = async (item: OpportunityItem) => {
    if (!profileId) { notify("Sign in to save opportunities"); return; }
    const next = !savedIds.includes(item.id);
    setSavedIds(ids => next ? [...ids, item.id] : ids.filter(id => id !== item.id));
    try { await setOpportunitySaved(item.id, profileId, next); }
    catch {
      setSavedIds(ids => next ? ids.filter(id => id !== item.id) : [...ids, item.id]);
      notify("Could not update saved opportunities");
    }
  };

  const openApply = (item: OpportunityItem) => {
    if (!profileId) { notify("Sign in to apply"); return; }
    if (isClosed(item)) { notify("Applications for this opportunity are closed"); return; }
    setDetailId(null);
    setApplyId(item.id);
  };

  const submitApply = async (draft: { coverNote: string; cv: File | null }) => {
    if (!profileId || !applyItem) return;
    await submitApplication(applyItem.id, profileId, draft);
    setStatuses(map => ({ ...map, [applyItem.id]: map[applyItem.id] ?? "submitted" }));
    notify(safeUrl(applyItem.applicationUrl) ? "Application sent. Finish it on the company site too." : "Application sent");
    setApplyId(null);
  };

  const withdraw = async (item: OpportunityItem) => {
    if (!profileId || !window.confirm(`Withdraw your application to ${item.title}?`)) return;
    setBusy(`withdraw:${item.id}`);
    try {
      await withdrawApplication(item.id, profileId);
      setStatuses(map => { const next = { ...map }; delete next[item.id]; return next; });
      notify("Application withdrawn");
    } catch { notify("Could not withdraw application"); }
    finally { setBusy(""); }
  };

  const remove = async (item: OpportunityItem) => {
    if (!window.confirm(`Delete "${item.title}"? Applications to it will be removed too.`)) return;
    try {
      await deleteOpportunity(item.id);
      setItems(rows => rows ? rows.filter(row => row.id !== item.id) : rows);
      setDetailId(null);
      notify("Opportunity deleted");
    } catch (cause) { notify(friendlyError(cause, "Could not delete opportunity")); }
  };

  const toggleFilled = async (item: OpportunityItem) => {
    try {
      await setOpportunityFilled(item.id, !item.isFilled);
      setItems(rows => rows?.map(row => row.id === item.id ? { ...row, isFilled: !item.isFilled } : row) ?? rows);
      notify(item.isFilled ? "Opportunity reopened" : "Marked as filled");
    } catch (cause) { notify(friendlyError(cause, "Could not update this opportunity")); }
  };

  const openCreate = () => {
    if (!profileId) { notify("Sign in to post an opportunity"); return; }
    setForm({ itemId: null });
  };

  const submitForm = async (input: OpportunityInput) => {
    if (!profileId) throw new Error("Sign in to post an opportunity.");
    const editing = form?.itemId ?? null;
    if (editing) await updateOpportunity(editing, input);
    else await createOpportunity(profileId, campusId, input);
    await refresh();
    setForm(null);
    setView("All"); setTypeFilter("All"); setQuery(""); setWorkFilter("All"); setLevelFilter("All"); setMatchOnly(false);
    notify(editing ? "Opportunity updated" : "Opportunity published");
  };

  /* sharing */
  const shareMessage = (item: OpportunityItem) => `${item.title} at ${item.company}${item.location ? ` · ${item.location}` : ""}. Find it in the Careers tab on CONNECT.`;
  const shareCopy = async (item: OpportunityItem) => {
    const text = shareMessage(item);
    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") await navigator.share({ title: item.title, text });
      else { await navigator.clipboard.writeText(text); notify("Copied to clipboard"); }
      setShareId(null);
    } catch (cause) {
      if ((cause as { name?: string }).name !== "AbortError") notify("Could not share. Try copying the title instead.");
    }
  };
  const shareFeed = async (item: OpportunityItem) => {
    if (!profileId) { notify("Sign in to share"); return; }
    const info = deadlineInfo(item.deadline);
    const body = `💼 ${item.title} at ${item.company}${item.location ? ` · ${item.location}` : ""}${info.kind !== "none" ? `\n${info.label}` : ""}\n\n${item.detail.slice(0, 240)}${item.detail.length > 240 ? "…" : ""}\n\nOpen the Careers tab to apply.`;
    try { await insertPost(profileId, body, campusId); notify("Shared to your campus feed"); setShareId(null); }
    catch (cause) { notify(friendlyError(cause, "Could not share to the feed")); }
  };

  /* alerts */
  const alertCriteria = { type: typeFilter !== "All" ? typeFilter : undefined, keyword: query.trim() || undefined, workMode: workFilter !== "All" ? workFilter : undefined };
  const alertCriteriaText = [alertCriteria.type, alertCriteria.keyword ? `“${alertCriteria.keyword}”` : "", alertCriteria.workMode].filter(Boolean).join(" · ") || "everything";
  const openAlerts = async () => {
    if (!profileId) { notify("Sign in to set up job alerts"); return; }
    setAlertsOpen(true);
    setAlerts(null);
    try { setAlerts(await fetchMyAlerts(profileId)); }
    catch (cause) { setAlerts([]); notify(friendlyError(cause, "Could not load your alerts")); }
  };
  const addAlert = async () => {
    if (!profileId) return;
    setAlertBusy(true);
    try { await createOpportunityAlert(profileId, alertCriteria); setAlerts(await fetchMyAlerts(profileId)); notify("Alert added. We will notify you about matches."); }
    catch (cause) { notify(friendlyError(cause, "Could not add this alert")); }
    finally { setAlertBusy(false); }
  };
  const removeAlert = async (id: string) => {
    try { await deleteOpportunityAlert(id); setAlerts(list => list?.filter(alert => alert.id !== id) ?? list); }
    catch (cause) { notify(friendlyError(cause, "Could not delete this alert")); }
  };

  const emptyMessage = view === "Saved" ? "You have not saved any opportunities yet. Tap the bookmark on one to keep it here."
    : view === "Applied" ? "You have not applied to anything yet."
    : view === "Posted by me" ? "You have not posted an opportunity yet. Know of a role or scholarship? Share it with your campus."
    : (items?.length ?? 0) === 0 ? "No opportunities have been posted at your university yet. Be the first to share one."
    : "No opportunities match your search or filters.";

  const renderCard = (item: OpportunityItem, index: number) => {
    const mine = owns(item);
    const status = statuses[item.id];
    const info = deadlineInfo(item.deadline);
    const closed = isClosed(item);
    const saved = savedIds.includes(item.id);
    const applicants = applicantCounts[item.id] ?? 0;
    const views = viewCounts[item.id] ?? 0;
    const matches = matchedSkills(item, mySkills);
    return (
      <article className={`card opportunity-card ${closed ? "is-closed" : ""}`} key={item.id}>
        <div className={`company-mark mark-${index % 4}`}>{item.company.slice(0, 1).toUpperCase()}</div>
        <div className="opportunity-info">
          <div className="opportunity-title">
            <h3><button type="button" className="career-link" onClick={() => setDetailId(item.id)}>{item.title}</button></h3>
            <span className="type-tag">{item.type}</span>
            {mine && <span className="type-tag">Yours</span>}
          </div>
          <p className="company-name">{item.company}{item.posterVerified && <VerifiedBadge size={14} />}</p>
          <div className="opportunity-detail">
            <span><MapPin size={14} />{item.location || "Location not specified"}{item.workMode ? ` · ${item.workMode}` : ""}</span>
            <span><Clock3 size={14} />{postedLabel(item.time)}</span>
            {item.isFilled ? <span className="career-deadline closed"><CalendarClock size={14} />Filled</span> : info.kind !== "none" && <span className={`career-deadline ${info.kind}`}><CalendarClock size={14} />{info.label}</span>}
          </div>
          <p className="opportunity-description career-clamp">{item.detail}</p>
          {(status || mine || matches.length > 0 || item.salary) && (
            <div className="career-flags">
              {item.salary && <span className="career-status">{item.salary}</span>}
              {matches.length > 0 && <span className="career-status accepted">{matches.length} skill match{matches.length === 1 ? "" : "es"}</span>}
              {status && <span className={`career-status ${status}`}>{STATUS_LABELS[status] ?? status}</span>}
              {mine && <span className="career-status">{applicants} applicant{applicants === 1 ? "" : "s"}</span>}
              {mine && <span className="career-status">{views} view{views === 1 ? "" : "s"}</span>}
            </div>
          )}
        </div>
        <div className="opportunity-actions">
          <button className="icon-btn" onClick={() => toggleSave(item)} aria-label={saved ? "Remove from saved" : "Save opportunity"} aria-pressed={saved}><Bookmark size={18} fill={saved ? "currentColor" : "none"} /></button>
          {mine ? (
            <button className="button button-dark" onClick={() => setApplicantsId(item.id)} aria-label="View applicants"><Users size={14} /> Applicants</button>
          ) : status ? (
            <button className="button button-light" disabled aria-label={STATUS_LABELS[status] ?? "Applied"}><Check size={14} /> {STATUS_SHORT[status] ?? "Applied"}</button>
          ) : (
            <button className="button button-dark" disabled={closed} onClick={() => openApply(item)} aria-label={closed ? closedLabel(item) : "Apply"}>{closed ? <><CalendarClock size={14} /> {closedLabel(item)}</> : <><Send size={14} /> Apply</>}</button>
          )}
          <button className="button button-light" onClick={() => setDetailId(item.id)} aria-label="Open details">Details <ArrowUpRight size={14} /></button>
        </div>
      </article>
    );
  };

  const renderDetail = (item: OpportunityItem) => {
    const mine = owns(item);
    const status = statuses[item.id];
    const info = deadlineInfo(item.deadline);
    const closed = isClosed(item);
    const url = safeUrl(item.applicationUrl);
    const saved = savedIds.includes(item.id);
    const applicants = applicantCounts[item.id] ?? 0;
    const views = viewCounts[item.id] ?? 0;
    const matches = matchedSkills(item, mySkills).map(skill => skill.toLowerCase());
    const facts = [item.workMode, item.experienceLevel, item.duration, item.salary].filter(Boolean) as string[];
    return (
      <Modal title={item.title} onClose={() => setDetailId(null)} wide>
        <div className="career-detail-tags">
          <span className="type-tag">{item.type}</span>
          {status && <span className={`career-status ${status}`}>{STATUS_LABELS[status] ?? status}</span>}
          {closed && <span className="career-status declined">{closedLabel(item)}</span>}
        </div>
        <p className="career-detail-company">{item.company}{item.posterVerified && <VerifiedBadge size={17} />}</p>
        <div className="career-detail-meta">
          <span><MapPin size={14} />{item.location || "Location not specified"}</span>
          <span><Clock3 size={14} />Posted {postedLabel(item.time)}</span>
          {info.kind !== "none" && <span className={`career-deadline ${info.kind}`}><CalendarClock size={14} />{info.label}{item.deadline ? ` · ${new Date(item.deadline).toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" })}` : ""}</span>}
          {mine && <span><Eye size={14} />{views} view{views === 1 ? "" : "s"} · {applicants} applicant{applicants === 1 ? "" : "s"}</span>}
        </div>
        {facts.length > 0 && <div className="career-facts">{facts.map(fact => <span key={fact} className="career-fact">{fact}</span>)}</div>}
        <p className="career-detail-desc">{item.detail || "No description provided."}</p>
        {item.skills.length > 0 && (
          <div className="career-skills">
            <small>Skills</small>
            <div>{item.skills.map(skill => <span key={skill} className={`career-fact ${matches.includes(skill.toLowerCase()) ? "match" : ""}`}>{matches.includes(skill.toLowerCase()) && <Check size={12} />}{skill}</span>)}</div>
          </div>
        )}
        {item.poster && (
          <div className="career-poster">
            <MediaImage className="avatar sm" src={item.poster.avatar} alt="" />
            <span><b>{item.poster.name}{item.posterVerified && <VerifiedBadge size={14} />}</b><small>Posted by · {item.poster.role}</small></span>
          </div>
        )}
        <div className="career-actions-row">
          {mine ? (
            <>
              <button className="button button-dark" onClick={() => { setDetailId(null); setApplicantsId(item.id); }}><Users size={14} />Applicants ({applicants})</button>
              <button className="button button-light" onClick={() => { setDetailId(null); setForm({ itemId: item.id }); }}><Pencil size={14} />Edit</button>
              <button className="button button-light" onClick={() => toggleFilled(item)}><Check size={14} />{item.isFilled ? "Reopen" : "Mark as filled"}</button>
              <button className="button button-light" onClick={() => remove(item)}><Trash2 size={14} />Delete</button>
            </>
          ) : status === "submitted" || status === "reviewing" ? (
            <button className="button button-light" disabled={busy === `withdraw:${item.id}`} onClick={() => withdraw(item)}><X size={14} />Withdraw application</button>
          ) : status ? (
            <button className="button button-light" disabled><Check size={14} />{STATUS_LABELS[status] ?? "Applied"}</button>
          ) : (
            <button className="button button-dark" disabled={closed} onClick={() => openApply(item)}><Send size={14} />{closed ? (item.isFilled ? "Position filled" : "Applications closed") : "Apply now"}</button>
          )}
          {url && <a className="button button-light" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} />Company site</a>}
          <button className="button button-light" onClick={() => toggleSave(item)}><Bookmark size={14} fill={saved ? "currentColor" : "none"} />{saved ? "Saved" : "Save"}</button>
          <button className="button button-light" onClick={() => { setDetailId(null); setShareId(item.id); }}><Share2 size={14} />Share</button>
          {!mine && <button className="button button-light" onClick={() => { if (!profileId) { notify("Sign in to ask for a referral"); return; } setDetailId(null); setReferralId(item.id); }}><Handshake size={14} />Ask for referral</button>}
          {!mine && item.poster?.profileId && item.poster.profileId !== profileId && <button className="button button-light" onClick={() => { setDetailId(null); onMessage(item.poster as Person); }}><Mail size={14} />Message</button>}
          {!mine && <button className="button button-light" onClick={() => { if (!profileId) { notify("Sign in to report"); return; } setDetailId(null); setReportId(item.id); }}><Flag size={14} />Report</button>}
        </div>
      </Modal>
    );
  };

  return (
    <>
      <div className="opportunity-banner">
        <div><span className="eyebrow">YOUR NEXT CHAPTER</span><h2>Make your next move.</h2><p>Opportunities worth showing up for.</p></div>
        <div className="opportunity-art"><BriefcaseBusiness size={39} /><span>{items ? tabCounts.All : 0}</span></div>
      </div>
      <div className="discover-tools">
        <div className="search-field"><Search size={17} /><input placeholder="Search roles, skills, companies..." value={query} onChange={e => setQuery(e.target.value)} aria-label="Search opportunities" /></div>
        <select className="career-sort" value={sort} onChange={e => setSort(e.target.value as SortKey)} aria-label="Sort opportunities">
          <option value="newest">Newest</option>
          <option value="closing">Deadline</option>
          {mySkills.length > 0 && <option value="match">Best match</option>}
        </select>
      </div>
      <div className="career-tabs" role="tablist">
        {VIEWS.filter(name => name !== "Posted by me" || authenticated).map(name => (
          <button key={name} role="tab" aria-selected={view === name} className={`career-tab ${view === name ? "active" : ""}`} onClick={() => setView(name)}>{VIEW_LABELS[name]}<span>{tabCounts[name]}</span></button>
        ))}
      </div>
      <div className="chips">{TYPE_FILTERS.map(type => <button className={typeFilter === type ? "chip active" : "chip"} key={type} onClick={() => setTypeFilter(type)}>{type}</button>)}</div>
      <div className="career-toolbar">
        <button className={`career-tool ${filtersOpen || activeFilterCount ? "on" : ""}`} onClick={() => setFiltersOpen(open => !open)} aria-expanded={filtersOpen}><SlidersHorizontal size={15} />Filters{activeFilterCount ? <span>{activeFilterCount}</span> : null}</button>
        <button className="career-tool" onClick={openAlerts}><Bell size={15} />Job alerts</button>
      </div>
      {filtersOpen && (
        <div className="career-filters card">
          <div><small>Work mode</small><div className="chips">{["All", ...WORK_MODES].map(mode => <button key={mode} className={workFilter === mode ? "chip active" : "chip"} onClick={() => setWorkFilter(mode)}>{mode}</button>)}</div></div>
          <div><small>Experience</small><div className="chips">{["All", ...EXPERIENCE_LEVELS].map(level => <button key={level} className={levelFilter === level ? "chip active" : "chip"} onClick={() => setLevelFilter(level)}>{level}</button>)}</div></div>
          {authenticated && <label className="career-switch"><input type="checkbox" checked={matchOnly} disabled={mySkills.length === 0} onChange={e => setMatchOnly(e.target.checked)} /> Matches my profile skills{mySkills.length === 0 ? " (add skills to your profile)" : ""}</label>}
          {activeFilterCount > 0 && <button className="button button-light" onClick={() => { setWorkFilter("All"); setLevelFilter("All"); setMatchOnly(false); }}>Clear filters</button>}
        </div>
      )}
      {closingSaved.length > 0 && (
        <button className="career-reminder" onClick={() => { setView("Saved"); setSort("closing"); }}>
          <CalendarClock size={18} />
          <span><b>{closingSaved.length} saved {closingSaved.length === 1 ? "opportunity closes" : "opportunities close"} within 3 days</b><small>{closingSaved.map(item => item.title).slice(0, 2).join(", ")}{closingSaved.length > 2 ? "…" : ""}</small></span>
          <ArrowUpRight size={16} />
        </button>
      )}
      <div className="section-head">
        <div><h2>University opportunities</h2><p>Jobs, internships and more at {universityName || "your university"}</p></div>
        <button className="button career-post-btn" onClick={openCreate}><Plus size={16} /> Post</button>
      </div>
      {view === "All" && <label className="career-switch"><input type="checkbox" checked={showClosed} onChange={e => setShowClosed(e.target.checked)} /> Show closed opportunities</label>}
      <div className="opportunity-list">
        {loadError ? (
          <div className="card career-error"><p>{loadError}</p><button className="button button-light" onClick={() => setReloadKey(key => key + 1)}>Try again</button></div>
        ) : items === null ? (
          <><div className="career-skeleton" /><div className="career-skeleton" /><div className="career-skeleton" /></>
        ) : filtered.length === 0 ? (
          <div className="card empty-state">{emptyMessage}</div>
        ) : filtered.map(renderCard)}
      </div>
      {detail && renderDetail(detail)}
      {form && <OpportunityForm key={form.itemId ?? "new"} item={formItem} onClose={() => setForm(null)} onSubmit={submitForm} />}
      {applyItem && <ApplyModal item={applyItem} onClose={() => setApplyId(null)} onSubmit={submitApply} />}
      {applicantsItem && <ApplicantsModal item={applicantsItem} onClose={() => setApplicantsId(null)} onMessage={person => { setApplicantsId(null); onMessage(person); }} notify={notify} />}
      {reportItem && profileId && <ReportModal item={reportItem} profileId={profileId} onClose={() => setReportId(null)} notify={notify} />}
      {referralItem && <ReferralModal item={referralItem} universityId={campusId} profileId={profileId} onClose={() => setReferralId(null)} onMessage={person => { setReferralId(null); onMessage(person); }} />}
      {shareItem && <ShareModal item={shareItem} onClose={() => setShareId(null)} onFeed={() => shareFeed(shareItem)} onCopy={() => shareCopy(shareItem)} />}
      {alertsOpen && <AlertsModal alerts={alerts} criteria={alertCriteriaText} busy={alertBusy} onCreate={addAlert} onDelete={removeAlert} onClose={() => setAlertsOpen(false)} />}
    </>
  );
}