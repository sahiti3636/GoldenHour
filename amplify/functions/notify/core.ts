/**
 * Email wording and the decisions behind each email, with no AWS calls, so they run in tests.
 * Used by the notify Lambda (invites, "meeting moved", scheduling reminders) and by the
 * leave-reminder Lambda ("time to leave").
 *
 * Readers are older residents: short sentences, plain words, large text, one clear link.
 */
import { createHash } from 'node:crypto';

/** 497 → "8:17 am". Times are minutes after midnight in India. */
export function clock(min: number) {
  const h = Math.floor(min / 60) % 24;
  const m = Math.round(min % 60);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** Today in India as "YYYY-MM-DD", and the minute of the day there. */
export function nowIST(at = new Date()) {
  const t = new Date(at.getTime() + 330 * 60_000);
  return { date: t.toISOString().slice(0, 10), minute: t.getUTCHours() * 60 + t.getUTCMinutes() };
}

/**
 * EventBridge Scheduler's at() time for a minute of a day in India (used with timezone Asia/Kolkata).
 * Minutes past midnight (1440 or more) or before it (below 0) move to the next or previous day.
 */
export function atIST(date: string, minute: number) {
  const t = new Date(Date.parse(`${date}T00:00:00Z`) + Math.round(minute) * 60_000);
  return `at(${t.toISOString().slice(0, 19)})`;
}

/** Minutes since 1970 for a minute of a day in India, so times on different days compare correctly. */
const absMinute = (date: string, minute: number) => Date.parse(`${date}T00:00:00Z`) / 60_000 + minute;

/**
 * The rows that really belong to a group: those owned by one of its members. Anyone signed in can
 * create a Member row with any groupId, so a row whose owner is not in the group's `memberIds` is
 * someone outside the group and is ignored. (Amplify fills in `owner` itself; it cannot be forged.)
 */
export const inGroup = <T extends { owner?: string | null }>(rows: T[], memberIds: string[] | undefined) =>
  rows.filter((r) => !!r.owner && (memberIds ?? []).includes(r.owner));

/** One schedule per member of a group, so a new plan replaces the old reminder. Max 64 characters. */
export const scheduleName = (groupId: string, memberId: string) =>
  'leave-' + createHash('sha256').update(`${groupId}:${memberId}`).digest('hex').slice(0, 40);

export const isEmail = (s: string) => s.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(s);

/**
 * Sites an invite link may point to: this app's Amplify sites, or the local preview.
 * `appId` is the Amplify app id when deployed by Amplify; without it only the local preview is allowed.
 */
export function originAllowed(origin: string, appId: string | undefined) {
  if (/^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(origin)) return true;
  return !!appId && new RegExp(`^https://[a-z0-9-]+\\.${appId}\\.amplifyapp\\.com$`).test(origin);
}

/* ------------------------------------------------------------------ deciding */

/** The parts of the stored records these emails read. */
export type PlanImage = {
  groupId: string;
  plan?: { reason?: string; plan?: { status?: string; spotId?: string | null; meetMin?: number | null; explanation?: string } };
  /** Who asked for this plan, as "sub::username". */
  changedBy?: string;
  /** Each member's time to leave home, minutes after midnight, by Member id. */
  leaves?: Record<string, number>;
};
export type MemberImage = { id: string; name: string; claimed?: boolean | null; owner?: string | null; emailMe?: boolean | null };

/** Members who have an account and have not turned plan emails off. */
export const wantsEmail = (m: MemberImage) => !!m.claimed && !!m.owner && m.emailMe !== false;

/**
 * What a new plan means for email: who hears that the meeting moved, and each member's reminder.
 * The meeting has moved when the agreed bench changed from one bench to another.
 * Reminders are set for times still ahead today or later; any other member's reminder is cancelled.
 */
export function decide(old: PlanImage | undefined, now: PlanImage, members: MemberImage[], date: string, at = nowIST()) {
  const before = old?.plan?.plan;
  const after = now.plan?.plan;
  const clockNow = absMinute(at.date, at.minute);
  const ahead = absMinute(date, after?.meetMin ?? 0) > clockNow;
  const moved =
    ahead && after?.status === 'ok' && !!before?.spotId && !!after.spotId && before.spotId !== after.spotId
      ? members.filter((m) => wantsEmail(m) && m.owner !== now.changedBy)
      : [];
  const reminders: { memberId: string; minute: number }[] = [];
  const cancel: string[] = [];
  for (const m of members) {
    const leave = after?.status === 'ok' ? now.leaves?.[m.id] : undefined;
    const future = leave !== undefined && absMinute(date, leave) > clockNow + 1;
    if (wantsEmail(m) && future) reminders.push({ memberId: m.id, minute: leave });
    else cancel.push(m.id);
  }
  return { moved, reminders, cancel };
}

/* ------------------------------------------------------------------ wording */

export type Email = { subject: string; text: string; html: string };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function email(subject: string, lines: string[], link?: { href: string; label: string }, why = ''): Email {
  const text = [...lines, ...(link ? ['', `${link.label}: ${link.href}`] : []), ...(why ? ['', why] : [])].join('\n');
  const p = (s: string) => `<p style="margin:0 0 16px">${esc(s)}</p>`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#fbf6ef;font:18px/1.5 Georgia,serif;color:#2b1d24">
<div style="max-width:520px;margin:auto">
<p style="margin:0 0 20px;font-size:22px;font-weight:bold">GoldenHour</p>
${lines.map(p).join('\n')}
${link ? `<p style="margin:24px 0"><a href="${esc(link.href)}" style="display:inline-block;padding:16px 28px;background:#3b2530;color:#fff;border-radius:28px;text-decoration:none;font-weight:bold">${esc(link.label)}</a></p>` : ''}
${why ? `<p style="margin:32px 0 0;font-size:15px;color:#6b5a62">${esc(why)}</p>` : ''}
</div></body></html>`;
  return { subject, text, html };
}

const turnOff = 'You get this email because you are in this group on GoldenHour. To stop these emails, open GoldenHour, tap your name and untick "Email me".';

export const inviteEmail = (from: string, group: string, link: string) =>
  email(
    `${from} invited you to GoldenHour`,
    [`${from} would like you to join "${group}" on GoldenHour.`, 'GoldenHour finds a sunny spot in the park where friends can meet, and tells everyone when to leave.'],
    { href: link, label: 'Join the group' },
    `${from} typed in your email address. If you were not expecting this, you can ignore it.`,
  );

export const movedEmail = (group: string, explanation: string, site?: string) =>
  email(
    `Meeting moved: ${group}`,
    ['The meeting place has changed.', explanation],
    site ? { href: site, label: 'Open GoldenHour' } : undefined,
    turnOff,
  );

export const leaveEmail = (group: string, meetMin: number, explanation: string, site?: string) =>
  email(
    `Time to leave: ${group}`,
    [`It is time to leave now, to meet your friends at ${clock(meetMin)}.`, explanation],
    site ? { href: site, label: 'Open GoldenHour' } : undefined,
    turnOff,
  );
