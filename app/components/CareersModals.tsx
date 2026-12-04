"use client";

import { FormEvent, ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { BadgeCheck, Bell, Check, Copy, FileText, Flag, LoaderCircle, Mail, Megaphone, Paperclip, Plus, Send, Trash2, X } from "lucide-react";
import { Person } from "../../data/mock";
import MediaImage from "./MediaImage";
import {
  EXPERIENCE_LEVELS, OPPORTUNITY_TYPES, OpportunityAlert, OpportunityApplicant, OpportunityInput, OpportunityItem, REPORT_REASONS, WORK_MODES,
  fetchOpportunityApplicants, fetchReferralCandidates, getApplicationCvUrl, setApplicationStatus, submitReport,
} from "../../lib/supabase/data";
import { STATUS_LABELS, STATUS_ORDER, friendlyError, safeUrl, toDateInput } from "./careersUtil";

export function Modal({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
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

function Foot({ note, children }: { note?: string; children: ReactNode }) {
  return <div className="career-foot"><span className="career-foot-note">{note}</span><span className="career-foot-actions">{children}</span></div>;
}

export function VerifiedBadge({ size = 15 }: { size?: number }) {
  return <BadgeCheck size={size} className="career-verified" aria-label="Verified" />;
}

/* ---------------------------------------------------------------- post / edit */
export function OpportunityForm({ item, onClose, onSubmit }: { item: OpportunityItem | null; onClose: () => void; onSubmit: (input: OpportunityInput) => Promise<void> }) {
  const [title, setTitle] = useState(item?.title ?? "");
  const [company, setCompany] = useState(item?.company ?? "");
  const [type, setType] = useState(item?.type ?? "Internship");
  const [location, setLocation] = useState(item?.location ?? "");
  const [workMode, setWorkMode] = useState(item?.workMode ?? "");
  const [deadline, setDeadline] = useState(toDateInput(item?.deadline ?? null));
  const [experience, setExperience] = useState(item?.experienceLevel ?? "");
  const [salary, setSalary] = useState(item?.salary ?? "");
  const [duration, setDuration] = useState(item?.duration ?? "");
  const [skills, setSkills] = useState((item?.skills ?? []).join(", "));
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
      await onSubmit({ title, company, type, location, description, applicationUrl: url, deadline, workMode, experienceLevel: experience, salary, duration, skills });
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
          <label className="form-label">Location<input value={location} maxLength={100} onChange={e => setLocation(e.target.value)} placeholder="e.g. Dhaka" /></label>
          <label className="form-label">Work mode<select value={workMode} onChange={e => setWorkMode(e.target.value)}><option value="">Not specified</option>{WORK_MODES.map(mode => <option key={mode}>{mode}</option>)}</select></label>
        </div>
        <div className="career-form-row">
          <label className="form-label">Deadline (optional)<input type="date" value={deadline} min={item ? undefined : today} onChange={e => setDeadline(e.target.value)} /></label>
          <label className="form-label">Experience level<select value={experience} onChange={e => setExperience(e.target.value)}><option value="">Any</option>{EXPERIENCE_LEVELS.map(level => <option key={level}>{level}</option>)}</select></label>
        </div>
        <div className="career-form-row">
          <label className="form-label">Salary / stipend<input value={salary} maxLength={100} onChange={e => setSalary(e.target.value)} placeholder="e.g. ৳15,000 / month" /></label>
          <label className="form-label">Duration<input value={duration} maxLength={60} onChange={e => setDuration(e.target.value)} placeholder="e.g. 3 months" /></label>
        </div>
        <label className="form-label">Skills (comma separated, up to 10)<input value={skills} onChange={e => setSkills(e.target.value)} placeholder="e.g. React, SQL, Figma" /></label>
        <label className="form-label">Application link (optional)<input type="url" value={url} maxLength={500} onChange={e => setUrl(e.target.value)} placeholder="https://company.com/careers/role" /></label>
        <label className="form-label">Description<textarea value={description} maxLength={4000} rows={6} onChange={e => setDescription(e.target.value)} placeholder="What the role involves, requirements, how to apply..." /></label>
        <div className="career-counter">{description.length}/4000</div>
        {error && <p className="career-form-error" role="alert">{error}</p>}
        <Foot note="Visible to your university.">
          <button type="button" className="button button-light" onClick={onClose}>Cancel</button>
          <button type="submit" className="button button-dark" disabled={saving}>{saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}{item ? "Save changes" : "Publish"}</button>
        </Foot>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- apply */
export function ApplyModal({ item, onClose, onSubmit }: { item: OpportunityItem; onClose: () => void; onSubmit: (draft: { coverNote: string; cv: File | null }) => Promise<void> }) {
  const [note, setNote] = useState("");
  const [cv, setCv] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const external = safeUrl(item.applicationUrl);

  const pickFile = (file: File | null) => {
    setError("");
    if (!file) { setCv(null); return; }
    if (!/\.(pdf|docx?)$/i.test(file.name)) { setError("Attach your CV as a PDF or Word file."); return; }
    if (file.size > 5 * 1024 * 1024) { setError("Your CV must be 5 MB or smaller."); return; }
    setCv(file);
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    try { await onSubmit({ coverNote: note, cv }); }
    catch (cause) { setError(friendlyError(cause, "Could not send your application.")); setBusy(false); }
  };

  return (
    <Modal title={`Apply · ${item.title}`} onClose={onClose}>
      <p className="modal-description">{item.company}. A short note and your CV help the poster. Both are optional.</p>
      <label className="form-label">Cover note<textarea value={note} maxLength={1000} rows={5} onChange={e => setNote(e.target.value)} placeholder="Why are you a good fit?" /></label>
      <div className="career-counter">{note.length}/1000</div>
      <label className="form-label">CV (PDF or Word, up to 5 MB)
        <input type="file" accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={e => pickFile(e.target.files?.[0] ?? null)} />
      </label>
      {cv && <p className="career-file"><Paperclip size={14} />{cv.name}</p>}
      {external && <p className="career-hint">This posting also has a company application link. Send this application first, then finish on their site.</p>}
      {error && <p className="career-form-error" role="alert">{error}</p>}
      <Foot>
        <button className="button button-light" onClick={onClose}>Cancel</button>
        <button className="button button-dark" disabled={busy} onClick={submit}>{busy ? <LoaderCircle size={15} className="spin" /> : <Send size={15} />}Send application</button>
      </Foot>
    </Modal>
  );
}

/* ---------------------------------------------------------------- applicants */
export function ApplicantsModal({ item, onClose, onMessage, notify }: { item: OpportunityItem; onClose: () => void; onMessage: (person: Person) => void; notify: (message: string) => void }) {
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

  const openCv = async (row: OpportunityApplicant) => {
    if (!row.cvPath) return;
    try {
      const url = await getApplicationCvUrl(row.cvPath);
      const opened = window.open(url, "_blank", "noopener,noreferrer");
      if (!opened) window.location.assign(url);
    } catch (cause) { notify(friendlyError(cause, "Could not open this CV.")); }
  };

  return (
    <Modal title={`Applicants · ${item.title}`} onClose={onClose} wide>
      {error ? <p className="career-form-error">{error}</p> : rows === null ? <div className="career-skeleton" /> : rows.length === 0 ? <p className="modal-description">No one has applied yet.</p> : (
        <div className="career-applicants">
          {rows.map(row => (
            <div className="career-applicant" key={row.id}>
              <MediaImage className="avatar sm" src={row.avatar} alt="" />
              <span className="grow"><b>{row.name}</b><small>{[row.headline, row.department].filter(Boolean).join(" · ") || "CONNECT member"} · {new Date(row.createdAt).toLocaleDateString("en", { day: "numeric", month: "short" })}</small></span>
              <span className="career-applicant-actions">
                <select value={row.status} onChange={e => changeStatus(row, e.target.value)} aria-label={`Status for ${row.name}`}>
                  {STATUS_ORDER.map(status => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}
                </select>
                <button className="button button-light" onClick={() => onMessage({ id: 0, profileId: row.profileId, isRegistered: true, name: row.name, role: row.headline, school: "", avatar: row.avatar })}><Mail size={14} />Message</button>
              </span>
              {(row.coverNote || row.cvPath) && (
                <div className="career-applicant-extra">
                  {row.coverNote && <p>{row.coverNote}</p>}
                  {row.cvPath && <button className="button button-light" onClick={() => openCv(row)}><FileText size={14} />{row.cvName || "View CV"}</button>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

/* ---------------------------------------------------------------- report */
export function ReportModal({ item, profileId, onClose, notify }: { item: OpportunityItem; profileId: string; onClose: () => void; notify: (message: string) => void }) {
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
      <Foot>
        <button className="button button-light" onClick={onClose}>Cancel</button>
        <button className="button button-dark" disabled={!reason || busy} onClick={submit}><Flag size={15} />Submit report</button>
      </Foot>
    </Modal>
  );
}

/* ---------------------------------------------------------------- referral */
export function ReferralModal({ item, universityId, profileId, onClose, onMessage }: { item: OpportunityItem; universityId: string; profileId: string | null; onClose: () => void; onMessage: (person: Person) => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    fetchReferralCandidates(universityId, item.company, profileId).then(rows => { if (active) setPeople(rows); }).catch(cause => { if (active) setError(friendlyError(cause, "Could not search for people.")); });
    return () => { active = false; };
  }, [universityId, item.company, profileId]);

  return (
    <Modal title={`Ask for a referral · ${item.company}`} onClose={onClose}>
      <p className="modal-description">Alumni and members from your university who mention {item.company} on their profile. Send a short, polite message and say which role you are applying for.</p>
      {error ? <p className="career-form-error">{error}</p> : people === null ? <div className="career-skeleton" /> : people.length === 0 ? (
        <p className="modal-description">No one at your university lists {item.company} yet. Try searching Discover for people in the same field, or ask in a campus group.</p>
      ) : (
        <div className="career-applicants">
          {people.map(person => (
            <div className="career-applicant" key={person.profileId}>
              <MediaImage className="avatar sm" src={person.avatar} alt="" />
              <span className="grow"><b>{person.name}</b><small>{person.tag === "Alumni" ? "Alumni · " : ""}{person.role}</small></span>
              <span className="career-applicant-actions"><button className="button button-light" onClick={() => onMessage(person)}><Mail size={14} />Message</button></span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

/* ---------------------------------------------------------------- alerts */
export function AlertsModal({ alerts, criteria, busy, onCreate, onDelete, onClose }: { alerts: OpportunityAlert[] | null; criteria: string; busy: boolean; onCreate: () => void; onDelete: (id: string) => void; onClose: () => void }) {
  const describe = (alert: OpportunityAlert) => [alert.type, alert.keyword ? `“${alert.keyword}”` : "", alert.location, alert.workMode].filter(Boolean).join(" · ") || "Any new opportunity";
  return (
    <Modal title="Job alerts" onClose={onClose}>
      <p className="modal-description">Get a notification when a new opportunity at your university matches an alert. You can keep up to 5.</p>
      {alerts === null ? <div className="career-skeleton" /> : alerts.length === 0 ? <p className="modal-description">You have no alerts yet.</p> : (
        <div className="career-applicants">
          {alerts.map(alert => (
            <div className="career-applicant career-alert-row" key={alert.id}>
              <span className="career-alert-icon"><Bell size={18} /></span>
              <span className="grow"><b>{describe(alert)}</b></span>
              <button className="icon-btn" onClick={() => onDelete(alert.id)} aria-label="Delete alert"><Trash2 size={16} /></button>
            </div>
          ))}
        </div>
      )}
      <Foot note={`Current filters: ${criteria}`}>
        <button className="button button-dark" disabled={busy || (alerts?.length ?? 0) >= 5} onClick={onCreate}>{busy ? <LoaderCircle size={15} className="spin" /> : <Plus size={15} />}Alert me for these filters</button>
      </Foot>
    </Modal>
  );
}

/* ---------------------------------------------------------------- share */
export function ShareModal({ item, onClose, onFeed, onCopy }: { item: OpportunityItem; onClose: () => void; onFeed: () => Promise<void>; onCopy: () => Promise<void> }) {
  const [busy, setBusy] = useState("");
  const run = async (key: string, action: () => Promise<void>) => { setBusy(key); try { await action(); } finally { setBusy(""); } };
  return (
    <Modal title="Share opportunity" onClose={onClose}>
      <p className="modal-description">{item.title} · {item.company}</p>
      <div className="career-share-options">
        <button className="button button-light" disabled={Boolean(busy)} onClick={() => run("feed", onFeed)}>{busy === "feed" ? <LoaderCircle size={16} className="spin" /> : <Megaphone size={16} />}Post to campus feed</button>
        <button className="button button-light" disabled={Boolean(busy)} onClick={() => run("copy", onCopy)}>{busy === "copy" ? <LoaderCircle size={16} className="spin" /> : <Copy size={16} />}Share or copy message</button>
      </div>
    </Modal>
  );
}
