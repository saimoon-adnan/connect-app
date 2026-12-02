"use client";

import "./careers.css";
import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Bookmark, BriefcaseBusiness, CalendarClock, Check, Clock3, ExternalLink, Flag, LoaderCircle, Mail, MapPin, Pencil, Plus, Search, Send, Trash2, Users, X } from "lucide-react";
import { Person } from "../../data/mock";
import {
  NUB_UNIVERSITY_ID, OPPORTUNITY_TYPES, OpportunityApplicant, OpportunityInput, OpportunityItem, REPORT_REASONS,
  applyForOpportunity, createOpportunity, deleteOpportunity, fetchApplicationCounts, fetchMyApplicationStatuses,
  fetchOpportunityApplicants, fetchSavedOpportunityIds, fetchUniversityOpportunities, setApplicationStatus,
  setOpportunitySaved, submitReport, updateOpportunity, withdrawApplication,
} from "../../lib/supabase/data";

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
type SortKey = "newest" | "closing";

const TYPE_FILTERS: string[] = ["All", ...OPPORTUNITY_TYPES.map(type => type.label)];
const STATUS_LABELS: Record<string, string> = { submitted: "Applied", reviewing: "Under review", accepted: "Accepted", declined: "Not selected" };
const STATUS_SHORT: Record<string, string> = { submitted: "Applied", reviewing: "In review", accepted: "Accepted", declined: "Declined" };
const STATUS_ORDER = ["submitted", "reviewing", "accepted", "declined"];
const DAY = 86_400_000;

function friendlyError(cause: unknown, fallback: string): string {
  const message = cause instanceof Error ? cause.message : typeof cause === "object" && cause && "message" in cause ? String((cause as { message: unknown }).message) : "";
  if (/row-level security|permission denied|violates check constraint|schema cache|does not exist/i.test(message)) {
    return "Database update missing or not allowed. Run 20261201000100_careers.sql in Supabase, then try again.";
  }
  return message || fallback;
}

function safeUrl(value?: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const startOfDay = (value: number) => { const date = new Date(value); date.setHours(0, 0, 0, 0); return date.getTime(); };

function deadlineInfo(deadline: string | null): { kind: "none" | "closed" | "soon" | "open"; label: string } {
  if (!deadline) return { kind: "none", label: "" };
  const end = new Date(deadline).getTime();
  if (Number.isNaN(end)) return { kind: "none", label: "" };
  const now = Date.now();
  if (end < now) return { kind: "closed", label: "Closed" };
  const days = Math.round((startOfDay(end) - startOfDay(now)) / DAY);
  if (days <= 0) return { kind: "soon", label: "Closes today" };
  if (days === 1) return { kind: "soon", label: "Closes tomorrow" };
  if (days <= 7) return { kind: "soon", label: `Closes in ${days} days` };
  const date = new Date(end);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return { kind: "open", label: `Closes ${date.toLocaleDateString("en", sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" })}` };
}

const isClosed = (item: OpportunityItem) => deadlineInfo(item.deadline).kind === "closed";
const postedLabel = (time: string) => (time === "0m" ? "Just now" : `${time} ago`);

function toDateInput(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const byNewest = (a: OpportunityItem, b: OpportunityItem) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
const closingRank = (item: OpportunityItem) => (isClosed(item) ? 2 : item.deadline ? 0 : 1);
const byClosing = (a: OpportunityItem, b: OpportunityItem) => {
  const ra = closingRank(a), rb = closingRank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0) return new Date(a.deadline as string).getTime() - new Date(b.deadline as string).getTime();
  return byNewest(a, b);
};

function Modal({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const [host, setHost] = useState<Element | null>(null);
  useEffect(() => { setHost(document.querySelector(".app-shell") ?? document.body); }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!host) return null;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={`modal careers-modal ${wide ? "careers-modal-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div><span className="eyebrow">CAREERS</span><h2>{title}</h2></div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>
        {children}
      </div>
    </div>,
    host,
  );
}

function OpportunityForm({ item, onClose, onSubmit }: { item: OpportunityItem | null; onClose: () => void; onSubmit: (input: OpportunityInput) => Promise<void> }) {
  const [title, setTitle] = useState(item?.title ?? "");
  const [company, setCompany] = useState(item?.company ?? "");
  const [type, setType] = useState(item?.type ?? "Internship");
  const [location, setLocation] = useState(item?.location ?? "");
  const [deadline, setDeadline] = useState(toDateInput(item?.deadline ?? null));
  const [url, setUrl] = useState(item?.applicationUrl ?? "");
  const [description, setDescription] = useState(item?.detail ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const today = toDateInput(new Date().toISOString());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (title.trim().length < 3) { setError("Add a title (at least 3 characters)."); return; }
    if (!company.trim()) { setError("Add the company or organization."); return; }
    if (!description.trim()) { setError("Describe the opportunity and its requirements."); return; }
    if (url.trim() && !safeUrl(url)) { setError("The application link must start with http:// or https://"); return; }
    setSaving(true);
    setError("");
    try {
      await onSubmit({ title, company, type, location, description, applicationUrl: url, deadline });
    } catch (cause) {
      setError(friendlyError(cause, "Could not save this opportunity."));
      setSaving(false);
    }
  };

  return (
    <Modal title={item ? "Edit opportunity" : "Post an opportunity"} onClose={onClose} wide>
      <form onSubmit={submit}>
        <label className="form-label">Title<input value={title} maxLength={120} onChange={e => setTitle(e.target.value)} placeholder="e.g. Junior Frontend Developer" /></label>
        <div className="career-form-row">
          <label className="form-label">Company / organization<input value={company} maxLength={100} onChange={e => setCompany(e.target.value)} placeholder="e.g. Brain Station 23" /></label>
          <label className="form-label">Type<select value={type} onChange={e => setType(e.target.value)}>{OPPORTUNITY_TYPES.map(option => <option key={option.label}>{option.label}</option>)}</select></label>
        </div>
        <div className="career-form-row">
          <label className="form-label">Location<input value={location} maxLength={100} onChange={e => setLocation(e.target.value)} placeholder="e.g. Dhaka, Remote" /></label>
          <label className="form-label">Deadline (optional)<input type="date" value={deadline} min={item ? undefined : today} onChange={e => setDeadline(e.target.value)} /></label>
        </div>
        <label className="form-label">Application link (optional)<input type="url" value={url} maxLength={500} onChange={e => setUrl(e.target.value)} placeholder="https://company.com/careers/role" /></label>
        <label className="form-label">Description<textarea value={description} maxLength={4000} rows={6} onChange={e => setDescription(e.target.value)} placeholder="What the role involves, requirements, how to apply..." /></label>
        <div className="career-counter">{description.length}/4000</div>
        {error && <p className="career-form-error" role="alert">{error}</p>}
        <div className="career-foot">
          <span className="career-foot-note">Visible to your university.</span>
          <span className="career-foot-actions">
            <button type="button" className="button button-light" onClick={onClose}>Cancel</button>
            <button type="submit" className="button button-dark" disabled={saving}>{saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}{item ? "Save changes" : "Publish"}</button>
          </span>
        </div>
      </form>
    </Modal>
  );
}

function ApplicantsModal({ item, onClose, onMessage, notify }: { item: OpportunityItem; onClose: () => void; onMessage: (person: Person) => void; notify: (message: string) => void }) {
  const [rows, setRows] = useState<OpportunityApplicant[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    fetchOpportunityApplicants(item.id).then(data => { if (active) setRows(data); }).catch(cause => { if (active) setError(friendlyError(cause, "Could not load applicants.")); });
    return () => { active = false; };
  }, [item.id]);

  const changeStatus = async (row: OpportunityApplicant, status: string) => {
    const previous = row.status;
    setRows(list => list?.map(r => r.id === row.id ? { ...r, status } : r) ?? list);
    try { await setApplicationStatus(row.id, status); }
    catch (cause) {
      setRows(list => list?.map(r => r.id === row.id ? { ...r, status: previous } : r) ?? list);
      notify(friendlyError(cause, "Could not update status."));
    }
  };

  return (
    <Modal title={`Applicants · ${item.title}`} onClose={onClose} wide>
      {error ? <p className="career-form-error">{error}</p> : rows === null ? <div className="career-skeleton" /> : rows.length === 0 ? <p className="modal-description">No one has applied yet.</p> : (
        <div className="career-applicants">
          {rows.map(row => (
            <div className="career-applicant" key={row.id}>
              <img className="avatar sm" src={row.avatar} alt="" />
              <span className="grow"><b>{row.name}</b><small>{[row.headline, row.department].filter(Boolean).join(" · ") || "CONNECT member"} · {new Date(row.createdAt).toLocaleDateString("en", { day: "numeric", month: "short" })}</small></span>
              <span className="career-applicant-actions">
                <select value={row.status} onChange={e => changeStatus(row, e.target.value)} aria-label={`Status for ${row.name}`}>
                  {STATUS_ORDER.map(status => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}
                </select>
                <button className="button button-light" onClick={() => onMessage({ id: 0, profileId: row.profileId, isRegistered: true, name: row.name, role: row.headline, school: "", avatar: row.avatar })}><Mail size={14} />Message</button>
              </span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function ReportModal({ item, profileId, onClose, notify }: { item: OpportunityItem; profileId: string; onClose: () => void; notify: (message: string) => void }) {
  const [reason, setReason] = useState("");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await submitReport({ reporterId: profileId, targetType: "opportunity", targetId: item.id, reportedProfileId: item.createdBy, reason, details: details.trim() });
      notify("Thanks. We will review this posting.");
      onClose();
    } catch (cause) {
      notify(friendlyError(cause, "Could not send the report."));
      setBusy(false);
    }
  };
  return (
    <Modal title="Report opportunity" onClose={onClose}>
      <p className="modal-description">{item.title} · {item.company}</p>
      <label className="form-label">Reason<select value={reason} onChange={e => setReason(e.target.value)}><option value="">Select a reason</option>{REPORT_REASONS.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}</select></label>
      <label className="form-label">Details (optional)<textarea value={details} maxLength={500} rows={3} onChange={e => setDetails(e.target.value)} placeholder="What looks wrong with this posting?" /></label>
      <div className="career-foot">
        <span className="career-foot-note" />
        <span className="career-foot-actions">
          <button className="button button-light" onClick={onClose}>Cancel</button>
          <button className="button button-dark" disabled={!reason || busy} onClick={submit}>Submit report</button>
        </span>
      </div>
    </Modal>
  );
}

export default function CareersPage({ authenticated, profileId, universityId, universityName, notify, onMessage }: Props) {
  const [items, setItems] = useState<OpportunityItem[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("All");
  const [view, setView] = useState<View>("All");
  const [sort, setSort] = useState<SortKey>("newest");
  const [showClosed, setShowClosed] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [form, setForm] = useState<{ itemId: string | null } | null>(null);
  const [applicantsId, setApplicantsId] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [busy, setBusy] = useState("");

  const fetchItems = useCallback(() => fetchUniversityOpportunities(universityId || undefined), [universityId]);

  useEffect(() => {
    let active = true;
    setItems(null);
    setLoadError("");
    fetchItems().then(rows => { if (active) setItems(rows); }).catch(cause => { if (active) setLoadError(friendlyError(cause, "Could not load opportunities.")); });
    return () => { active = false; };
  }, [fetchItems, reloadKey]);

  useEffect(() => {
    if (!profileId) { setSavedIds([]); setStatuses({}); return; }
    let active = true;
    fetchSavedOpportunityIds(profileId).then(ids => { if (active) setSavedIds(ids); }).catch(() => undefined);
    fetchMyApplicationStatuses(profileId).then(map => { if (active) setStatuses(map); }).catch(() => undefined);
    return () => { active = false; };
  }, [profileId]);

  useEffect(() => {
    if (!profileId || !items) return;
    const mine = items.filter(item => item.createdBy === profileId).map(item => item.id);
    if (!mine.length) { setCounts({}); return; }
    let active = true;
    fetchApplicationCounts(mine).then(map => { if (active) setCounts(map); }).catch(() => undefined);
    return () => { active = false; };
  }, [items, profileId]);

  const refresh = async () => { try { setItems(await fetchItems()); } catch { /* keep current list */ } };
  const owns = (item: OpportunityItem) => Boolean(profileId) && item.createdBy === profileId;
  const detail = detailId ? items?.find(item => item.id === detailId) ?? null : null;
  const applicantsItem = applicantsId ? items?.find(item => item.id === applicantsId) ?? null : null;
  const reportItem = reportId ? items?.find(item => item.id === reportId) ?? null : null;
  const formItem = form?.itemId ? items?.find(item => item.id === form.itemId) ?? null : null;

  const viewCounts = useMemo(() => {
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
      if (q && !`${item.title} ${item.company} ${item.location} ${item.type} ${item.detail}`.toLowerCase().includes(q)) return false;
      if (view === "Saved") return savedIds.includes(item.id);
      if (view === "Applied") return item.id in statuses;
      if (view === "Posted by me") return Boolean(profileId) && item.createdBy === profileId;
      return showClosed || !isClosed(item);
    });
    return rows.sort(sort === "closing" ? byClosing : byNewest);
  }, [items, query, typeFilter, view, sort, showClosed, savedIds, statuses, profileId]);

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

  const apply = async (item: OpportunityItem) => {
    if (!profileId) { notify("Sign in to apply"); return; }
    if (isClosed(item)) { notify("Applications for this opportunity are closed"); return; }
    setBusy(`apply:${item.id}`);
    try {
      await applyForOpportunity(item.id, profileId);
      setStatuses(map => ({ ...map, [item.id]: map[item.id] ?? "submitted" }));
      notify(safeUrl(item.applicationUrl) ? "Application recorded. Finish it on the company site too." : "Application submitted");
    } catch { notify("Could not submit application"); }
    finally { setBusy(""); }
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

  const openCreate = () => {
    if (!profileId) { notify("Sign in to post an opportunity"); return; }
    setForm({ itemId: null });
  };

  const submitForm = async (input: OpportunityInput) => {
    if (!profileId) throw new Error("Sign in to post an opportunity.");
    if (form?.itemId) await updateOpportunity(form.itemId, input);
    else await createOpportunity(profileId, universityId || NUB_UNIVERSITY_ID, input);
    await refresh();
    setForm(null);
    setView("All"); setTypeFilter("All"); setQuery("");
    notify(form?.itemId ? "Opportunity updated" : "Opportunity published");
  };

  const emptyMessage = view === "Saved" ? "You have not saved any opportunities yet. Tap the bookmark on one to keep it here."
    : view === "Applied" ? "You have not applied to anything yet."
    : view === "Posted by me" ? "You have not posted an opportunity yet. Know of a role or scholarship? Share it with your campus."
    : (items?.length ?? 0) === 0 ? "No opportunities have been posted at your university yet. Be the first to share one."
    : "No opportunities match your search.";

  const renderCard = (item: OpportunityItem, index: number) => {
    const owner = owns(item);
    const status = statuses[item.id];
    const info = deadlineInfo(item.deadline);
    const closed = info.kind === "closed";
    const saved = savedIds.includes(item.id);
    const applicantCount = counts[item.id] ?? 0;
    return (
      <article className={`card opportunity-card ${closed ? "is-closed" : ""}`} key={item.id}>
        <div className={`company-mark mark-${index % 4}`}>{item.company.slice(0, 1).toUpperCase()}</div>
        <div className="opportunity-info">
          <div className="opportunity-title">
            <h3><button type="button" className="career-link" onClick={() => setDetailId(item.id)}>{item.title}</button></h3>
            <span className="type-tag">{item.type}</span>
            {owner && <span className="type-tag">Yours</span>}
          </div>
          <p className="company-name">{item.company}</p>
          <div className="opportunity-detail">
            <span><MapPin size={14} />{item.location || "Location not specified"}</span>
            <span><Clock3 size={14} />{postedLabel(item.time)}</span>
            {info.kind !== "none" && <span className={`career-deadline ${info.kind}`}><CalendarClock size={14} />{info.label}</span>}
          </div>
          <p className="opportunity-description career-clamp">{item.detail}</p>
          {(status || owner) && (
            <div className="career-flags">
              {status && <span className={`career-status ${status}`}>{STATUS_LABELS[status] ?? status}</span>}
              {owner && <span className="career-status">{applicantCount} applicant{applicantCount === 1 ? "" : "s"}</span>}
            </div>
          )}
        </div>
        <div className="opportunity-actions">
          <button className="icon-btn" onClick={() => toggleSave(item)} aria-label={saved ? "Remove from saved" : "Save opportunity"} aria-pressed={saved}><Bookmark size={18} fill={saved ? "currentColor" : "none"} /></button>
          {owner ? (
            <button className="button button-dark" onClick={() => setApplicantsId(item.id)} aria-label="View applicants"><Users size={14} /> Applicants</button>
          ) : status ? (
            <button className="button button-light" disabled aria-label={STATUS_LABELS[status] ?? "Applied"}><Check size={14} /> {STATUS_SHORT[status] ?? "Applied"}</button>
          ) : (
            <button className="button button-dark" disabled={closed || busy === `apply:${item.id}`} onClick={() => apply(item)} aria-label={closed ? "Closed" : "Apply"}>{closed ? <><CalendarClock size={14} /> Closed</> : <><Send size={14} /> Apply</>}</button>
          )}
          <button className="button button-light" onClick={() => setDetailId(item.id)} aria-label="Open details">Details <ArrowUpRight size={14} /></button>
        </div>
      </article>
    );
  };

  const renderDetail = (item: OpportunityItem) => {
    const owner = owns(item);
    const status = statuses[item.id];
    const info = deadlineInfo(item.deadline);
    const closed = info.kind === "closed";
    const url = safeUrl(item.applicationUrl);
    const saved = savedIds.includes(item.id);
    return (
      <Modal title={item.title} onClose={() => setDetailId(null)} wide>
        <div className="career-detail-tags">
          <span className="type-tag">{item.type}</span>
          {status && <span className={`career-status ${status}`}>{STATUS_LABELS[status] ?? status}</span>}
          {closed && <span className="career-status declined">Closed</span>}
        </div>
        <p className="career-detail-company">{item.company}</p>
        <div className="career-detail-meta">
          <span><MapPin size={14} />{item.location || "Location not specified"}</span>
          <span><Clock3 size={14} />Posted {postedLabel(item.time)}</span>
          {info.kind !== "none" && <span className={`career-deadline ${info.kind}`}><CalendarClock size={14} />{info.label}{item.deadline ? ` · ${new Date(item.deadline).toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" })}` : ""}</span>}
        </div>
        <p className="career-detail-desc">{item.detail || "No description provided."}</p>
        {item.poster && (
          <div className="career-poster">
            <img className="avatar sm" src={item.poster.avatar} alt="" />
            <span><b>{item.poster.name}</b><small>Posted by · {item.poster.role}</small></span>
          </div>
        )}
        <div className="career-actions-row">
          {owner ? (
            <>
              <button className="button button-dark" onClick={() => { setDetailId(null); setApplicantsId(item.id); }}><Users size={14} />Applicants ({counts[item.id] ?? 0})</button>
              <button className="button button-light" onClick={() => { setDetailId(null); setForm({ itemId: item.id }); }}><Pencil size={14} />Edit</button>
              <button className="button button-light" onClick={() => remove(item)}><Trash2 size={14} />Delete</button>
            </>
          ) : status === "submitted" || status === "reviewing" ? (
            <button className="button button-light" disabled={busy === `withdraw:${item.id}`} onClick={() => withdraw(item)}><X size={14} />Withdraw application</button>
          ) : status ? (
            <button className="button button-light" disabled><Check size={14} />{STATUS_LABELS[status] ?? "Applied"}</button>
          ) : (
            <button className="button button-dark" disabled={closed || busy === `apply:${item.id}`} onClick={() => apply(item)}><Send size={14} />{closed ? "Applications closed" : "Apply now"}</button>
          )}
          {url && <a className="button button-light" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} />Company site</a>}
          <button className="button button-light" onClick={() => toggleSave(item)}><Bookmark size={14} fill={saved ? "currentColor" : "none"} />{saved ? "Saved" : "Save"}</button>
          {!owner && item.poster?.profileId && item.poster.profileId !== profileId && <button className="button button-light" onClick={() => { setDetailId(null); onMessage(item.poster as Person); }}><Mail size={14} />Message</button>}
          {!owner && <button className="button button-light" onClick={() => { if (!profileId) { notify("Sign in to report"); return; } setDetailId(null); setReportId(item.id); }}><Flag size={14} />Report</button>}
        </div>
      </Modal>
    );
  };

  return (
    <>
      <div className="opportunity-banner">
        <div><span className="eyebrow">YOUR NEXT CHAPTER</span><h2>Make your next move.</h2><p>Opportunities worth showing up for.</p></div>
        <div className="opportunity-art"><BriefcaseBusiness size={39} /><span>{items ? viewCounts.All : 0}</span></div>
      </div>
      <div className="discover-tools">
        <div className="search-field"><Search size={17} /><input placeholder="Search roles, companies, locations..." value={query} onChange={e => setQuery(e.target.value)} aria-label="Search opportunities" /></div>
        <select className="career-sort" value={sort} onChange={e => setSort(e.target.value as SortKey)} aria-label="Sort opportunities"><option value="newest">Newest</option><option value="closing">Deadline</option></select>
      </div>
      <div className="career-tabs" role="tablist">
        {VIEWS.filter(name => name !== "Posted by me" || authenticated).map(name => (
          <button key={name} role="tab" aria-selected={view === name} className={`career-tab ${view === name ? "active" : ""}`} onClick={() => setView(name)}>{VIEW_LABELS[name]}<span>{viewCounts[name]}</span></button>
        ))}
      </div>
      <div className="chips">{TYPE_FILTERS.map(type => <button className={typeFilter === type ? "chip active" : "chip"} key={type} onClick={() => setTypeFilter(type)}>{type}</button>)}</div>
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
      {applicantsItem && <ApplicantsModal item={applicantsItem} onClose={() => setApplicantsId(null)} onMessage={person => { setApplicantsId(null); onMessage(person); }} notify={notify} />}
      {reportItem && profileId && <ReportModal item={reportItem} profileId={profileId} onClose={() => setReportId(null)} notify={notify} />}
    </>
  );
}