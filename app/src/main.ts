import * as M from './model.ts';
import * as C from './cloud.ts';
import * as I from './install.ts';
import { icon, logo } from './icons.ts';
import { drawMap } from './minimap.ts';
import type { Actor, createMap, Layers, Look, PinState } from './map3d.ts';
import type { StreetInfo } from './street.ts';

declare const IMAGES: Record<string, string>;
declare const WALK: boolean;
const { clock, spotById } = M;

type Screen = 'setup' | 'map' | 'spot' | 'plan' | 'late' | 'short' | 'round';
type SoloMode = 'round' | 'destination' | 'run';
type Solo = {
  mode: SoloMode;
  place: string;
  from: number;
  until: number;
  pace: M.Pace;
  stepFree: boolean;
  minutes: number;
  sit: number;
  runKm: number;
  pick: string;
  leave: number | null;
};
/** A walk in progress. Times are epoch milliseconds. */
type Live = { id: string; req: M.RoundRequest; started: number; paused: number | null; idle: number; leave: number };
type Saved = {
  alone: boolean;
  solo: Solo;
  live: Live | null;
  mode: M.Mode;
  group: string;
  breakMin: number;
  runKm: number;
  dest: string;
  date: string;
  you: string;
  friends: M.Friend[];
  /** The shared copy of this group on the backend, once shared or joined. */
  cloud: { groupId: string; link: string } | null;
  spotId: string;
  delay: M.Delay | null;
  /** More minutes for each friend, by friend id: a shared group's delays, or a move after a bench was taken. */
  delays: Record<string, number>;
  /** Benches found taken on `date` (shared ids); plans leave them out. */
  taken: string[];
  /** Why the plan moved, shown on the plan while it is at that bench. */
  note: { spotId: string; text: string } | null;
  shorten: number | null;
  /** Friends already on the way after a mid-walk replan (see M.checkpointsAt). */
  checkpoints: Record<string, M.Checkpoint> | null;
  reports: M.Report[];
  /** Sun checks made on this phone outside a shared group (a shared group's are on the backend). */
  checks: M.SunCheck[];
  saved: string[];
  layers: Layers;
  look: Look;
  fog: boolean;
};

/* ------------------------------------------------------------------- state */

const KEY = 'goldenhour.v1';
const now = M.bengaluruNow();
const fresh = (): Saved => ({
  alone: false,
  solo: {
    mode: 'round',
    place: 'Maple Hostel',
    from: 480,
    until: 570,
    pace: 'Normal',
    stepFree: false,
    minutes: 30,
    sit: 0,
    runKm: 2,
    pick: '',
    leave: null,
  },
  live: null,
  mode: 'break',
  group: 'Chai before class',
  breakMin: 10,
  runKm: 2,
  dest: 'lakeside',
  date: '',
  you: 'asha',
  friends: M.defaultFriends(),
  cloud: null,
  spotId: '',
  delay: null,
  delays: {},
  taken: [],
  note: null,
  shorten: null,
  checkpoints: null,
  reports: [],
  checks: [],
  saved: [],
  layers: { trees: true, edge: true, benches: false, sunPath: false },
  look: 'light',
  fog: false,
});
const state = fresh();
try {
  Object.assign(state, JSON.parse(localStorage.getItem(KEY) || '{}'));
} catch {
  /* Private browsing or an unreadable save. Start fresh. */
}
if (!state.date || state.date < now.date) {
  // Once the group's window has passed, plan for tomorrow.
  const past = now.minute > (state.alone ? state.solo.until - 20 : Math.min(...state.friends.map((f) => f.from)));
  Object.assign(state, { date: M.addDays(now.date, past ? 1 : 0), spotId: '', delay: null, delays: {}, taken: [], note: null, shorten: null, checkpoints: null });
  state.reports = state.reports.filter((r) => r.date >= now.date);
  state.live = null;
  state.solo.leave = null;
}
const store = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* The plan still works for this visit. */
  }
};
const save = () => {
  store();
  schedulePush();
};

/** The map is showing the walk in progress instead of a plan. */
let onWalk = false;
let screen: Screen = 'setup',
  viewing = state.spotId || 'lakeside',
  cameFrom: Screen = 'map',
  minute = 500,
  pending: M.Delay | null = null,
  /** Where the others are on the way when the pending delay is reported (mid-walk replanning). */
  pendingStops: { at: number; checkpoints: Record<string, M.Checkpoint> } | null = null;

/** Everyone in the plan. On your own, that is just you. */
const ME = 'me';
const crew = (): M.Friend[] => {
  const { place, from, until, pace, stepFree } = state.solo;
  return state.alone ? [{ id: ME, name: 'You', place, from, until, pace, stepFree }] : state.friends;
};
const mode = (): M.Mode => (state.alone ? (state.dest === 'any' ? 'break' : 'destination') : state.mode);
const rounding = () => state.alone && state.solo.mode !== 'destination';

/** In a shared group, every delay comes from the group's plan (`delays`); `delay` only remembers the last report. */
const grouped = () => !!state.cloud && !state.alone;
const request = (over: Partial<M.Request> = {}): M.Request => ({
  date: state.date,
  friends: crew(),
  breakMin: state.shorten ?? state.breakMin,
  mode: mode(),
  runKm: state.runKm,
  delay: grouped() ? null : state.delay,
  delays: state.delays,
  checkpoints: state.checkpoints,
  reports: state.reports,
  taken: state.taken,
  ...over,
});
const current = (over?: Partial<M.Request>) => M.evaluate(spotById(state.spotId), request(over));
const alternative = (over?: Partial<M.Request>) =>
  M.rank(request(over)).find((p) => p.feasible && p.spot.id !== state.spotId);

const roundRequest = (): M.RoundRequest => {
  const s = state.solo;
  return {
    ...s,
    date: state.date,
    reports: state.reports,
    minutes: s.mode === 'run' ? undefined : s.minutes,
    metres: s.mode === 'run' ? s.runKm * 1000 : undefined,
    sit: s.mode === 'run' ? 0 : s.sit,
  };
};
let memo = { key: '', rounds: null as M.Rounds | null };
function rounds(): M.Rounds {
  const r = roundRequest();
  const key = JSON.stringify(r);
  if (memo.key !== key) memo = { key, rounds: M.planRounds(r) };
  return memo.rounds!;
}
function round(): M.Round | undefined {
  const all = rounds().rounds;
  const r = all.find((x) => x.id === state.solo.pick) ?? all[0];
  const { leave } = state.solo;
  if (!r || leave === null || leave === r.leave) return r;
  const moved = M.roundAt(r.id, roundRequest(), leave);
  return moved ? { ...moved, departures: r.departures } : r;
}
let liveMemo: { key: number; round: M.Round | undefined } = { key: 0, round: undefined };
function liveRound() {
  const { live } = state;
  if (live && liveMemo.key !== live.started)
    liveMemo = { key: live.started, round: M.roundAt(live.id, live.req, live.leave) };
  return live ? liveMemo.round : undefined;
}

/* ----------------------------------------------------------------- helpers */

const $ = <E extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<E>(sel)!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const minutes = (n: number) => n + (n === 1 ? ' minute' : ' minutes');
/** The first two sentences: "The courtyard is taken. Moving to the central walk adds …". */
const firstSentences = (text: string) => text.split(/(?<=\.) /).slice(0, 2).join(' ');
const colors = ['#c98a1e', '#8a4fb0', '#4c7a4a', '#3d78a8', '#b4523f', '#6d6a2e', '#7b5a48', '#48657a'];
const colorOf = (f: M.Friend) => colors[Math.max(0, state.friends.findIndex((x) => x.id === f.id)) % colors.length];
const nameOf = (f: M.Friend) => esc(f.name) + (f.id === state.you ? ' (You)' : '');
/** "Riya has", but "You have". */
const does = (f: M.Friend, one: string, you: string) => (f.id === ME ? 'You ' + you : esc(f.name) + ' ' + one);
const monogram = (f: M.Friend) =>
  `<span class="face" style="--c:${colorOf(f)}" aria-hidden="true">${esc(f.name.trim().slice(0, 1).toUpperCase() || '?')}</span>`;
const photo = (s: M.Spot, cls = '') =>
  `<img class="${cls}" src="${IMAGES[s.image]}" alt="Rendered view of ${esc(s.name)} in the park model" />`;
const dayName = (date: string) =>
  date === M.bengaluruNow().date
    ? 'Today'
    : date === M.addDays(M.bengaluruNow().date, 1)
      ? 'Tomorrow'
      : new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          timeZone: 'UTC',
        });
const segments = (name: string, options: [string | number, string][], value: string | number) =>
  `<div class="segments" role="group" aria-label="${name}">${options
    .map(
      ([v, label]) =>
        `<button data-act="${name}" data-v="${v}" aria-pressed="${v === value}">${label}</button>`,
    )
    .join('')}</div>`;
const bar = (back: Screen | 'return', light = false) =>
  `<header class="bar${light ? ' light' : ''}"><button class="round" data-act="go" data-v="${back}" aria-label="Back">${icon('left')}</button>${logo}</header>`;
const credit = `<button class="credit" data-act="credits">Map: OpenStreetMap <i></i> Model: Three.js</button>`;

let toastTimer = 0;
function toast(text: string) {
  $('#toast').textContent = text;
  $('#toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => $('#toast').classList.remove('on'), 3200);
}

/* ----------------------------------------------------------------- screens */

const modes: [M.Mode, string, string, string][] = [
  ['break', 'Plan a Break', 'Round / Meet', 'people'],
  ['destination', 'Go to a Destination', 'To a Destination', 'pin'],
  ['run', 'Run Club', 'Run Club', 'run'],
];

const soloModes: [SoloMode, string, string, string][] = [
  ['round', 'Take a Round', 'Take a Round', 'walk'],
  ['destination', 'Walk to a Spot', 'Walk to a Spot', 'pin'],
  ['run', 'Run', 'Run', 'run'],
];
const tabs = () => (state.alone ? soloModes : modes);
const tabOn = () => (state.alone ? state.solo.mode : state.mode);

const lengthRow = (label: string) =>
  `<div class="row"><span>${label}</span>${segments('length', [[5, '5 min'], [10, '10 min'], [15, '15 min']], state.breakMin)}</div>`;
const kmRow = (km: number) =>
  `<div class="row"><span>Distance</span>${segments('km', [[2, '2 km'], [3, '3 km'], [5, '5 km']], km)}</div>`;
const destRow = () =>
  `<div class="row"><label for="dest">Destination</label><div class="field"><select id="dest">${
    state.alone ? `<option value="any"${state.dest === 'any' ? ' selected' : ''}>Sunniest spot for me</option>` : ''
  }${M.spots
    .map((s) => `<option value="${s.id}"${s.id === state.dest ? ' selected' : ''}>${s.name}</option>`)
    .join('')}</select></div></div>`;
const dateChip = () => `<label class="date">${icon('calendar')}<span>${dayName(state.date)}</span>
  <input id="date" type="date" aria-label="Day" min="${M.bengaluruNow().date}" value="${state.date}" /></label>`;

function soloForm() {
  const s = state.solo;
  const cta = { round: 'Find my sunny round', destination: 'Plan my walk', run: 'Plan my run' }[s.mode];
  return `
      ${s.mode === 'round' ? `<div class="row"><span>How long</span>${segments('solo-min', [[15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '1 h']], s.minutes)}</div>
      <div class="row"><span>Sit in the sun</span>${segments('solo-sit', [[0, 'No'], [5, '5 min'], [10, '10 min']], s.sit)}</div>` : ''}
      ${s.mode === 'run' ? kmRow(s.runKm) : ''}
      ${s.mode === 'destination' ? destRow() + lengthRow('Stay for') : ''}
      <div class="heading"><h2>Your walk</h2>${dateChip()}</div>
      <div class="row"><label for="soloPlace">Starting from</label><div class="field"><select id="soloPlace">${M.places
        .map((p) => `<option${p.name === s.place ? ' selected' : ''}>${p.name}</option>`)
        .join('')}</select></div></div>
      <div class="row"><span>Free between</span><div class="times-pair"><input id="soloFrom" type="time" aria-label="Free from" value="${toTime(s.from)}" /><i>to</i><input id="soloUntil" type="time" aria-label="Back by" value="${toTime(s.until)}" /></div></div>
      <div class="row"><span>Pace</span>${segments('solo-pace', [['Leisure', 'Leisure'], ['Normal', 'Normal'], ['Brisk', 'Brisk']], s.pace)}</div>
      <label class="toggle"><span>Step-free route</span><input id="soloStep" type="checkbox"${s.stepFree ? ' checked' : ''} /></label>
      <p class="error" id="soloError" role="alert"></p>
      <button type="submit" class="main">${icon('sunrise', 'gold')}${cta}${icon('next')}</button>`;
}
function groupForm() {
  const cta = { break: 'Find our sunny spot', destination: 'Check the sun there', run: 'Plan our run' }[state.mode];
  return `
      <div class="row"><label for="group">Group</label>
        <div class="field"><input id="group" maxlength="32" autocomplete="off" value="${esc(state.group)}" />
        <button type="button" data-act="you" aria-label="Choose who you are">${icon('person')}</button></div></div>
      ${state.mode === 'destination' ? destRow() : ''}
      ${state.mode === 'run' ? kmRow(state.runKm) : ''}
      ${lengthRow(state.mode === 'run' ? 'Cool-down' : 'Break length')}
      <div class="heading"><h2>Friends</h2>${dateChip()}</div>
      <ul class="friends">${state.friends
        .map(
          (f) => `<li><button type="button" data-act="friend" data-v="${f.id}">${monogram(f)}
          <span><b>${nameOf(f)}</b><small>${esc(M.placeLabel(f.place))}</small></span>
          <span><b>${clock(f.from)} – ${clock(f.until)}</b><small>${f.pace} · ${f.stepFree ? 'Step-free' : 'Step-free off'}${f.maxWalk ? ' · walks up to ' + f.maxWalk + ' min' : ''}</small></span>
          ${icon('right')}</button></li>`,
        )
        .join('')}</ul>
      <button type="button" class="soft" data-act="add"${state.friends.length >= 8 ? ' disabled' : ''}>${icon('plus')}Add friend</button>
      ${C.online ? `<button type="button" class="soft" data-act="group-share">${icon('people')}${state.cloud ? 'Invite friends' : 'Share this group'}</button>` : ''}
      <button type="submit" class="main">${icon('sunrise', 'gold')}${cta}${icon('next')}</button>`;
}
function setupScreen() {
  return `
  <div class="setup">
    <div class="hero" style="background-image:url(${IMAGES.dusk})">
      ${I.installOffer() && !installLater ? `<button class="install" data-act="install">${icon('download')}<span>Install app</span></button>` : ''}
      ${C.online ? `<button class="account" data-act="account">${icon('person')}<span>${signedIn ? esc(signedIn) : 'Sign in'}</span></button>` : ''}
      ${logo}<p>${state.alone ? 'Find the sun. Step outside.' : 'Find the sun. Meet outdoors.'}</p>
      <div class="who" role="group" aria-label="Who is going">
        <button data-act="who" data-v="solo" aria-pressed="${state.alone}">${icon('person')}Just me</button>
        <button data-act="who" data-v="group" aria-pressed="${!state.alone}">${icon('people')}With friends</button></div>
      <div class="modes" role="group" aria-label="Plan type">${tabs()
        .map(([v, label]) => `<button data-act="mode" data-v="${v}" aria-pressed="${v === tabOn()}">${label}</button>`)
        .join('')}</div>
    </div>
    <form class="card form">
      ${state.live ? `<button type="button" class="soft resume" data-act="live-open">${icon('walk')}Your walk is in progress${icon('right')}</button>` : ''}
      ${state.alone ? soloForm() : groupForm()}
    </form>
  </div>`;
}

const pinState = (s: M.Spot, at: number, date = state.date): PinState =>
  !M.windowAt(M.sunWindows(s, date, state.reports), at) ? 'shaded' : s.treesNearby ? 'low' : 'sunny';

function spotScreen() {
  const s = spotById(viewing);
  const list = M.sunWindows(s, state.date, state.reports);
  const here = M.windowAt(list, minute);
  const next = list.find((w) => w.startMin > minute);
  const live = state.date === M.bengaluruNow().date && Math.abs(M.bengaluruNow().minute - minute) < 2;
  const when = live ? 'now' : 'at ' + clock(minute);
  const badge = here
    ? `Sunny ${when} · shade at ${clock(here.endMin)}`
    : next
      ? `Shaded ${when} · sun at ${clock(next.startMin)}`
      : `Shaded ${when} · no more sun ${live ? 'today' : 'that day'}`;
  const [rise, set] = M.daylight(state.date);
  const pos = (m: number) => (100 * (m - rise)) / (set - rise);
  // Label the window edges that have room. The full list follows below the bar.
  const labels: number[] = [];
  for (const m of [rise, set, ...list.flatMap((w) => [w.endMin, w.startMin])])
    if (labels.every((l) => Math.abs(pos(l) - pos(m)) > 18)) labels.push(m);
  const report = state.reports.find((r) => r.spotId === s.id && r.date === state.date);
  const marked = state.saved.includes(s.id);
  return `
  <div class="spot">
    <div class="cover">${photo(s)}
      <header class="over"><button class="round" data-act="go" data-v="return" aria-label="Back">${icon('back')}</button>
      <span><button class="round" data-act="share" aria-label="Share this spot">${icon('share')}</button>
      <button class="round${marked ? ' on' : ''}" data-act="bookmark" aria-pressed="${marked}" aria-label="Save this spot">${icon('bookmark')}</button></span></header>
      <span class="badge${here ? '' : ' dim'}">${badge}</span></div>
    <div class="body">
      <div class="title"><h1>${s.name}</h1><span>${s.seats === null ? 'Seats not mapped' : s.seats + ' seats'}</span></div>
      <p class="muted">${s.note} · ${s.bench}</p>
      <div class="chips">${M.stepFreeReach(s) ? `<span>${icon('check', 'gold')}Step-free path</span>` : ''}<span>${icon('walk')}${s.lowTraffic ? 'Low traffic' : 'Close to a road'}</span></div>
      <h2>Sun timeline <small>(${dayName(state.date).toLowerCase().replace(/^\w{3} /, (d) => d[0].toUpperCase() + d.slice(1))})</small></h2>
      <div class="timeline" role="img" aria-label="Sunny ${list.map((w) => clock(w.startMin) + ' to ' + clock(w.endMin)).join(', ') || 'at no time'}">
        ${list.map((w) => `<i style="left:${pos(w.startMin)}%;width:${pos(w.endMin) - pos(w.startMin)}%"></i>`).join('')}
        <b style="left:${Math.min(100, Math.max(0, pos(minute)))}%"></b></div>
      <div class="marks">${labels.map((m) => `<span style="left:${pos(m)}%" class="${m === rise ? 'start' : m === set ? 'end' : ''}">${clock(m)}</span>`).join('')}</div>
      <h3>Sunny periods</h3>
      <ul class="periods">${
        list
          .map(
            (w) =>
              `<li>${icon('sun', 'gold')}<b>${clock(w.startMin)} – ${clock(w.endMin)}</b><span>(${M.duration(w.endMin - w.startMin)})</span></li>`,
          )
          .join('') || '<li>No direct sun reaches this spot.</li>'
      }</ul>
      ${
        report
          ? `<div class="note">${icon('flag')}<span><b>You reported shade at ${clock(report.minute)}</b>Its sun is hidden for ${M.REPORT_MIN} minutes.</span><button data-act="undo-report">Undo</button></div>`
          : `<div class="note">${icon('unsure')}<span><b>${s.treesNearby ? 'Low confidence' : 'Estimate'}</b>${
              s.treesNearby
                ? 'Trees nearby may create earlier shade.'
                : 'Clear sky and building shade only. Trees and clouds are not counted.'
            }</span></div>`
      }
      ${checkLink(s)}
      <div class="actions"><button class="line" data-act="check">${icon('sun')}Check the sun</button>
      <button class="main" data-act="meet">${state.spotId === s.id && !rounding() ? `See ${state.alone ? 'my' : 'our'} plan` : state.alone ? 'Walk here' : 'Meet here'}${icon('next')}</button></div>
    </div>
  </div>`;
}

const arrivalRows = (p: M.Plan) =>
  `<ul class="arrivals">${p.arrivals
    .map(
      (a) => `<li><i style="background:${colorOf(a.friend)}"></i><b>${nameOf(a.friend)}</b>
      <span>${clock(a.arrive)}</span>${icon('next')}<span>home by ${clock(a.home)}</span></li>`,
    )
    .join('')}</ul>`;

/** How late each person can be before the bench changes, and before no bench works (planner/slack.ts). */
function slackRows(p: M.Plan) {
  if (!p.feasible) return '';
  const rows = M.howLate(request(), p.spot).map(({ friend, keepMin, anyMin, next, explanation }) => {
    if (keepMin === null || anyMin === null) return '';
    const here = keepMin === 0 ? 'On time' : `Up to ${keepMin} min`;
    const later = next
      ? `Then ${next.the}, up to ${anyMin} min late`
      : anyMin > keepMin
        ? `A bench still works up to ${anyMin} min late`
        : 'Later, no bench gives the full break';
    return `<li title="${esc(explanation)}"><i style="background:${colorOf(friend)}"></i><b>${nameOf(friend)}</b><span>${here}</span><small>${later}</small></li>`;
  });
  return `<h2>${state.alone ? 'How late can you be?' : 'How late can each person be?'}</h2>
      <p class="muted">${state.delay || state.checkpoints ? (state.alone ? 'How much later than this plan you can be' : 'How much later than this plan each person can be') : state.alone ? 'How late you can leave' : 'How late each person can leave'} and still have the full break at ${p.spot.the}.</p>
      <ul class="slack">${rows.join('')}</ul>`;
}

function planScreen() {
  const p = current();
  const you = crew().find((f) => f.id === (state.alone ? ME : state.you)) ?? crew()[0];
  const length = state.shorten ?? state.breakMin;
  const extra: string[] = [];
  const run = M.activityMinutes(request());
  if (run) extra.push(`Run ${state.runKm} km first, about ${run} min. Cool-down starts at ${clock(p.start)}.`);
  if (p.start > p.meet + run) extra.push(`The sun arrives at ${clock(p.start)}, so the break starts then.`);
  if (mode() === 'destination' || state.alone) {
    const mine = p.arrivals.find((a) => a.friend.id === you.id)!;
    extra.push(`Your ${mine.minutes} min walk is about ${Math.round(100 * M.sunShare(mine.walk, you.pace, state.date, mine.leave))}% in the sun.`);
  }
  if (p.shortOn) extra.push(`The map lists ${p.spot.seats} seats for ${crew().length} people.`);
  // Fair walking: why the planner chose this bench over one that starts sooner.
  const chosen = state.alone ? null : M.groupPlan(request());
  if (chosen?.fairNote && chosen.spotId === p.spot.spotId) extra.push(esc(chosen.fairNote));
  return `
  <div class="plan">${bar('map')}
    <div class="lead"><h1>${state.alone ? 'Your walk' : 'You are ' + esc(you.name)}</h1><p>${state.alone ? `Leave at ${clock(p.arrivals[0].leave)} from ${esc(M.placeLabel(you.place))}` : `${esc(state.group || 'Your group')} · ${length} min ${run ? 'cool-down' : 'break'}`}</p></div>
    <div class="route"><canvas id="route" role="img" aria-label="Walking routes to ${p.spot.name}"></canvas><span class="pin sunny chosen" id="routePin"><span class="disc">${icon('bench')}</span><i></i></span></div>
    <div class="card">
      <button class="meet" data-act="open" data-v="${p.spot.id}">${photo(p.spot)}<span><b>${state.alone ? '' : 'Meet at '}${p.spot.name}</b><small>${state.alone ? 'You arrive' : 'Meeting'} at ${clock(p.meet)} · ${dayName(state.date)}</small></span><em>${length} min</em></button>
      <dl class="facts">
        <div>${icon('calendar')}<dt>Break ends</dt><dd>${clock(p.end)}</dd></div>
        <div>${icon('clock')}<dt>Latest stay</dt><dd>${clock(p.latestStay)}</dd></div>
        <div>${icon('hourglass')}<dt>Min to spare</dt><dd>${p.spare} min</dd></div></dl>
      <p class="strip">${icon('clock')}${p.shade === null ? 'No direct sun at that time' : 'Shade reaches at ' + clock(p.shade)}</p>
      ${state.note?.spotId === p.spot.id ? `<p class="strip plain moved">${icon('bench')}${esc(state.note.text)}</p>` : ''}
      ${extra.map((t) => `<p class="strip plain">${icon('info')}${t}</p>`).join('')}
      <h2>${state.alone ? 'Your times' : 'Friend arrivals'}</h2>${arrivalRows(p)}
      ${slackRows(p)}
      ${seenRows()}
      <div class="actions"><button class="line" data-act="late">${icon('clock')}Running late</button>
      <button class="line" data-act="taken">${icon('bench')}Bench taken</button></div>
      <div class="actions">${state.alone ? `<button class="main" data-act="start" data-v="to-${p.spot.id}">${icon('walk')}Start walk</button>` : `<button class="main" data-act="check">${icon('sun')}Check the sun</button>`}</div>
      ${credit}
    </div>
  </div>`;
}

function lateScreen() {
  const delay = pending!;
  const who = crew().find((f) => f.id === delay.id)!;
  const stops = pendingStops?.checkpoints ?? state.checkpoints;
  const old = current({ delay, checkpoints: stops });
  const next = old.feasible ? null : alternative({ delay, checkpoints: stops })!;
  // Who is already on the way when the delay is reported. Their new routes start from where they are.
  const walking = pendingStops
    ? crew().filter((f) => f.id !== delay.id && pendingStops!.checkpoints[f.id] && !state.checkpoints?.[f.id])
    : [];
  const names = walking.map((f) => esc(f.name)).join(', ').replace(/, ([^,]+)$/, ' and $1');
  const onWay = walking.length
    ? `<p class="strip plain">${icon('walk')}<span>At ${clock(pendingStops!.at)}, when ${does(who, 'was', 'were')} due to leave, ${names} ${walking.length === 1 ? 'is' : 'are'} already on the way. Any new route starts from where they are and still ends at their own home.</span></p>`
    : '';
  const shown = next ?? old;
  const length = state.shorten ?? state.breakMin;
  const arrive = shown.arrivals.find((a) => a.friend.id === who.id)!.arrive;
  const tile = (p: M.Plan, on: boolean) =>
    `<div class="tile${on ? ' on' : ''}">${photo(p.spot)}<b>${p.spot.name}</b><span>${Math.min(p.sunny, length)} min of sun</span></div>`;
  // The team planner's own words (applyDelay), where they fit; the app's wording otherwise.
  const planned = M.lateExplanation(request({ delay: null, checkpoints: stops }), delay, spotById(state.spotId));
  const reason = planned
    ? esc(planned)
    : next
      ? `Switching to ${next.spot.the} gives ${state.alone ? 'you' : 'everyone'} ${minutes(length - old.sunny)} more of sun. At ${old.spot.the}, ${
          old.limit === 'shade'
            ? `shade arrives at ${clock(old.shade!)}, too soon after ${does(old.last.friend, 'gets there', 'get there').replace(/^You/, 'you')}`
            : old.limit === 'deadline'
              ? `${does(old.first.friend, 'has', 'have').replace(/^You/, 'you')} to leave before the break is over`
              : old.limit === 'closing'
                ? 'the park closes before the break is over'
                : 'there is no direct sun by then'
        }.`
      : `${old.spot.name} still has the full ${length} minutes of sun, so nothing needs to move. The break now starts at ${clock(old.start)}.`;
  return `
  <div class="late">${bar('plan')}
    <span class="tag">Simulated delay</span>
    <p class="alert">${icon('clock')}<span>${does(who, 'is', 'are')} <b>${delay.min} min</b> late, now arriving <b>${clock(arrive)}</b>.</span></p>
    <div class="swap${next ? '' : ' single'}">${tile(old, !next)}${next ? icon('next') + tile(next, true) : ''}</div>
    <p class="why">${icon('info')}<span>${reason}</span></p>
    ${onWay}
    <h2>New plan</h2>
    <ul class="lines"><li>${icon('bench')}<span>${state.alone ? 'Arrive at' : 'Meet at'} ${shown.spot.name}</span><b>${clock(shown.meet)}</b></li>
    <li>${icon('hourglass')}<span>Latest stay</span><b>${clock(shown.latestStay)}</b></li></ul>
    ${arrivalRows(shown)}
    <div class="actions">${
      next
        ? `<button class="line" data-act="keep">Keep ${old.spot.the}</button><button class="main" data-act="accept" data-v="${next.spot.id}">${state.alone ? 'Switch to' : 'Accept'} ${next.spot.the.replace(/^the /, state.alone ? 'the ' : '')}${state.alone ? '' : ' for everyone'}</button>`
        : `<button class="line" data-act="go" data-v="plan">Discard</button><button class="main" data-act="keep">${state.alone ? 'Update my times' : "Update everyone's times"}</button>`
    }</div>
  </div>`;
}

function shortScreen() {
  const p = current();
  const asked = state.shorten ?? state.breakMin;
  const other = alternative();
  const run = M.activityMinutes(request());
  const you = (name: string) => (state.alone ? name.replace(/^You/, 'you') : name);
  const last = you(esc(p.last.friend.name)),
    first = esc(p.first.friend.name);
  const leaveBy = p.first.friend.until - p.first.backMinutes;
  const why =
    p.limit === 'route' || p.limit === 'seats' || p.limit === 'far'
      ? esc(p.explanation)
      : p.limit === 'closing'
        ? p.sunny
          ? `The park closes at ${clock(p.latestStay)}. With ${last} arriving at ${clock(p.last.arrive)}${run ? ` and a ${run} min run` : ''}, only ${minutes(p.sunny)} of sun remain.`
          : `The park is closed by the time ${state.alone ? 'you are' : 'everyone is'} there at ${clock(p.meet + run)}.`
        : p.limit === 'sun'
      ? `Nearby buildings block the sun at ${p.spot.the} once ${state.alone ? 'you are' : 'everyone is'} there at ${clock(p.meet + run)}.`
      : p.limit === 'deadline'
        ? `${does(p.first.friend, 'has', 'have')} to leave by ${clock(leaveBy)} to be back at ${clock(p.first.friend.until)}. With ${last} arriving at ${clock(p.last.arrive)}${run ? ` and a ${run} min run` : ''}, ${p.sunny ? `only ${minutes(p.sunny)} of sun remain.` : 'there is no time left for the break.'}`
        : `Shade reaches ${p.spot.the} at ${clock(p.shade!)}. With ${last} arriving at ${clock(p.last.arrive)}${run ? ` and a ${run} min run` : ''}, only ${minutes(p.sunny)} of full sun remain.`;
  const third =
    p.limit === 'route'
      ? [icon('walk'), 'Checked step-free route', 'None yet']
      : p.limit === 'far'
        ? [icon('walk'), 'Comfortable walk', crew().filter((f) => f.maxWalk).map((f) => `${esc(f.name)} ${f.maxWalk} min`).join(', ')]
      : p.limit === 'seats'
        ? [icon('bench'), 'Mapped seats', `${p.spot.seats} for ${crew().length}`]
        : p.limit === 'closing'
          ? [icon('clock'), 'Park closes at', clock(p.latestStay)]
          : p.limit === 'deadline'
            ? [icon('hourglass'), `${first} must leave by`, clock(leaveBy)]
            : [icon('sun'), 'Shade comes at', p.shade === null ? 'Already shaded' : clock(p.shade)];
  return `
  <div class="short" style="--sky:url(${IMAGES.sunset})">${bar('setup')}
    <div class="banner"><h1>${p.sunny ? `Only ${p.sunny} sunny ${p.sunny === 1 ? 'minute' : 'minutes'}` : 'No sunny break'}<br />at ${p.spot.the}.</h1></div>
    <div class="card">
      <ul class="lines"><li>${icon('bench')}<span>Break asked for</span><b>${asked} min</b></li>
      <li>${icon('person')}<span>${state.alone ? 'You arrive' : 'Last to arrive'}</span><b>${state.alone ? '' : last + ' at '}${clock(p.last.arrive)}</b></li>
      <li>${third[0]}<span>${third[1]}</span><b>${third[2]}</b></li></ul>
      <div class="limit"><h2>What's limiting it?</h2><p>${why} Deadlines and step-free routes are unchanged.</p></div>
      <p class="promise">${icon('shield')}We never shorten your break without asking.</p>
    </div>
    <div class="choices">
      <button data-act="shorten"${p.sunny ? '' : ' disabled'}>${icon('clock')}<span>Shorten<br />(${p.sunny} min)</span></button>
      <button data-act="switch"${other ? ' class="pick"' : ' disabled'}>${icon('bench')}<span>Switch<br />spots</span></button>
      <button data-act="times"${other ? '' : ' class="pick"'}>${icon('later')}<span>Pick<br />another time</span></button></div>
    ${other ? `<p class="hint">${other.spot.name} has the full ${asked} min from ${clock(other.start)}.</p>` : `<p class="hint">No spot in the park fits the full ${asked} min in this window.</p>`}
  </div>`;
}

const km = (m: number) => (m < 950 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(1) + ' km');
const pct = (x: number) => Math.round(x * 100) + '%';
const stripBar = (r: M.Round, at?: number) => {
  const pos = (m: number) => (100 * (m - r.leave)) / (r.back - r.leave);
  return `<div class="timeline walkline" role="img" aria-label="${Math.round(r.sunny)} of ${Math.round(r.minutes)} minutes in the sun">${r.strip
    .filter((s) => s.lit)
    .map((s) => `<i style="left:${pos(s.start)}%;width:${pos(s.end) - pos(s.start)}%"></i>`)
    .join('')}${at === undefined ? '' : `<b style="left:${Math.min(100, pos(at))}%"></b>`}</div>`;
};
function roundScreen() {
  const r = round();
  const s = state.solo;
  const running = s.mode === 'run';
  if (!r) {
    const need = Math.ceil(rounds().shortest);
    return `
  <div class="short" style="--sky:url(${IMAGES.sunset})">${bar('setup')}
    <div class="banner"><h1>That ${running ? 'run' : 'round'} needs<br />a little more time.</h1></div>
    <div class="card"><ul class="lines"><li>${icon('clock')}<span>You are free for</span><b>${M.duration(s.until - s.from)}</b></li>
      <li>${icon('walk')}<span>The shortest that fits takes</span><b>${M.duration(need)}</b></li></ul>
      <p class="promise">${icon('info')}Widen your free time, pick a shorter ${running ? 'run' : 'round'}, or start closer to the park.</p></div>
    <div class="actions"><button class="main" data-act="go" data-v="setup">Change my plan</button></div>
  </div>`;
  }
  const best = Math.max(...r.departures.map((d) => d.share));
  const others = rounds().rounds.filter((x) => x.id !== r.id);
  const dark = r.sunny < 0.5;
  return `
  <div class="plan">${bar('map')}
    <div class="lead"><h1>${running ? 'Your run' : 'Your round'}</h1><p>From ${s.place} · ${dayName(state.date)}</p></div>
    <div class="route"><canvas id="route" role="img" aria-label="Route map. Gold stretches are in the sun, grey stretches are in shade."></canvas>
      <span class="key"><i class="sunny"></i>Sun<i class="shaded"></i>Shade</span></div>
    <div class="card">
      <h2 class="name">${r.name}</h2>
      <dl class="facts">
        <div>${icon('clock')}<dt>Leave</dt><dd>${clock(r.leave)}</dd></div>
        <div>${icon('flag')}<dt>Back by</dt><dd>${clock(Math.ceil(r.back))}</dd></div>
        <div>${icon(running ? 'run' : 'walk')}<dt>${Math.round(r.minutes)} min</dt><dd>${km(r.metres)}</dd></div></dl>
      <div class="sunline"><b>${Math.round(r.sunny)} min in the sun</b><span>${pct(r.share)}</span></div>
      ${stripBar(r)}
      ${dark ? `<p class="strip plain">${icon('info')}No direct sun reaches this route at that time.</p>` : ''}
      ${r.departures.length > 1 ? `<h2>When to leave</h2>
      <div class="departures" role="group" aria-label="Departure time">${r.departures
        .map(
          (d) => `<button data-act="leave" data-v="${d.leave}" aria-pressed="${d.leave === r.leave}" aria-label="${clock(d.leave)}, ${pct(d.share)} in the sun"><i class="${d.share > best - 0.02 ? 'best' : ''}" style="height:${Math.max(5, 100 * d.share)}%"></i></button>`,
        )
        .join('')}</div>
      <div class="ends"><span>${clock(r.departures[0].leave)}</span><span>Taller means more sun</span><span>${clock(r.departures[r.departures.length - 1].leave)}</span></div>` : ''}
      <h2>On the way</h2>
      <ul class="legs">${r.legs
        .map(
          (l) => `<li>${icon(l.metres ? (running ? 'run' : 'walk') : 'bench')}<span><b>${l.name}</b><small>${l.metres ? km(l.metres) + ' · ' : ''}${Math.max(1, Math.round(l.minutes))} min</small></span><em>${pct(l.sunny / l.minutes)} sun</em></li>`,
        )
        .join('')}</ul>
      ${others.length ? `<h2>Other ${running ? 'runs' : 'rounds'}</h2><ul class="others">${others
        .map((o) => `<li><button data-act="pick" data-v="${o.id}"><span><b>${o.name}</b><small>${km(o.metres)} · ${Math.round(o.minutes)} min · ${pct(o.share)} in the sun</small></span>${icon('right')}</button></li>`)
        .join('')}</ul>` : ''}
      <div class="actions"><button class="line" data-act="preview">${icon('play')}Preview in 3D</button>
      <button class="main" data-act="start" data-v="${r.id}">${icon(running ? 'run' : 'walk')}Start ${running ? 'run' : 'walk'}</button></div>
      ${credit}
    </div>
  </div>`;
}

/* --------------------------------------------------------------------- map */

let map: ReturnType<typeof createMap> | undefined;
let mapFailed = false;
/** Whoever is on the map, with where they are at every minute. */
let cast: Actor[] = [];
let playing = false,
  walkView = false;
const mapDate = () => (onWalk ? state.live!.req.date : state.date);
const shownRound = () => (onWalk ? liveRound() : rounding() ? round() : undefined);

function mapChrome() {
  $('#mapModes').innerHTML = onWalk
    ? ''
    : tabs()
        .map(
          ([v, , label, glyph]) =>
            `<button data-act="mode" data-v="${v}" aria-pressed="${v === tabOn()}">${icon(glyph)}${label}</button>`,
        )
        .join('');
  const [rise, set] = M.daylight(mapDate());
  const slider = $<HTMLInputElement>('#slider');
  slider.min = String(rise);
  slider.max = String(set);
  if (!onWalk) minute = Math.min(set, Math.max(rise, minute));
  slider.value = String(minute);
  $('#range').textContent = clock(rise) + ' — ' + clock(set);
  $('#dock').hidden = onWalk;
  $('#liveDock').hidden = !onWalk;
  if (!onWalk)
    $('#mapPlan').innerHTML =
      (rounding()
        ? state.solo.mode === 'run' ? 'See my run' : 'See my round'
        : current().feasible ? (state.alone ? 'See my plan' : 'See our plan') : 'See what is limiting it') + icon('next');
  mapTools();
}
function mapTools() {
  const set = (id: string, glyph: string, label: string, on: boolean) => {
    const el = $(id);
    el.innerHTML = icon(glyph);
    el.setAttribute('aria-label', label);
    el.classList.toggle('on', on);
  };
  $('#mapLook').innerHTML = icon('look');
  $('#mapLook').classList.toggle('on', !$('#looks').hidden);
  $('#mapLook').setAttribute('aria-expanded', String(!$('#looks').hidden));
  const busy = street !== 'off';
  $('#mapStreet').innerHTML = icon(busy ? 'close' : 'street') + (busy ? 'Cancel' : 'Street view');
  $('#mapStreet').classList.toggle('on', busy);
  $('#mapStreet').hidden = onWalk || street === 'in';
  $('#mapPlay').hidden = onWalk || busy;
  $('#mapView').hidden = $('#mapLocate').hidden = busy;
  $('#hint').hidden = street !== 'pick' && street !== 'photos';
  $('#hintText').textContent = street === 'photos' ? 'Tap a place to open it in Google Street View' : 'Tap a road, path or building to stand there';
  $('#photoMode').textContent = street === 'photos' ? 'Use the 3D view' : 'Open photos instead';
  $('#streetHere').textContent = shownRound() || !state.spotId ? 'My start' : 'My spot';
  $('#streetHere').hidden = street === 'photos';
  const inside = street === 'in';
  $('#steps').hidden = $('#streetInfo').hidden = $('#streetActions').hidden = !inside;
  $('#mapPlan').hidden = inside;
  $('#mapBack').dataset.act = inside ? 'street-exit' : 'go';
  $('#phone').classList.toggle('looking', inside);
  $('#phone').classList.toggle('picking', busy && !inside);
  map?.street.allow(!onWalk);
  map?.street.photos(street === 'photos');
  set('#mapPlay', playing ? 'pause' : 'play', playing ? 'Pause' : 'Play the plan', playing);
  set('#mapView', walkView ? 'map' : 'walk', walkView ? 'Back to the map view' : 'Walk along at street level', walkView);
  $('#phone').classList.toggle('street', walkView);
}

/* Street view: choosing a place, then standing in it. */
let street: 'off' | 'pick' | 'photos' | 'in' = 'off';
let standing: StreetInfo | undefined;
let shade: { key: string; test: ReturnType<typeof M.sunTest> } | undefined;
function streetPanel() {
  if (street !== 'in' || !standing) return;
  const { p, road, note, facing, photo } = standing;
  const key = p.map((n) => n.toFixed(1)).join();
  if (shade?.key !== key) shade = { key, test: M.sunTest(p) };
  const sunny = shade.test(M.sunAt(mapDate(), minute));
  const put = (id: string, text: string) => {
    if ($(id).textContent !== text) $(id).textContent = text;
  };
  put('#streetRoad', road);
  put('#streetNote', note ? `${note}` : facing);
  put('#streetSun', sunny ? 'In the sun' : 'In shade');
  $('#streetSun').classList.toggle('sunny', sunny);
  $<HTMLAnchorElement>('#streetPhoto').href = photo;
}
const streetHooks = {
  enter() {
    walkView = false;
    setPlaying(false);
    street = 'in';
    $('#looks').hidden = true;
    mapTools();
  },
  change(info: StreetInfo) {
    standing = info;
    streetPanel();
  },
  miss: () => toast('No mapped road or path there'),
  photo() {
    street = 'off';
    mapTools();
  },
};
function leaveStreet() {
  if (street === 'off') return;
  street = 'off';
  map?.street.leave();
  mapTools();
}

const looks: [Look, string, string][] = [
  ['light', 'Light', 'sun'],
  ['dark', 'Dark', 'moon'],
  ['festive', 'Festive', 'pine'],
];
function applyLook() {
  $('#looks').innerHTML =
    `<div class="looks">${looks
      .map(([v, label, glyph]) => `<button data-act="look" data-v="${v}" aria-pressed="${v === state.look}">${icon(glyph)}${label}</button>`)
      .join('')}</div>
    <button class="fogRow" data-act="fog" role="switch" aria-checked="${state.fog}">${icon('fog')}<span>Fog</span><i></i></button>
    <p>Changes the scene only. Sun times stay the same.</p>`;
  $('#mapScreen').classList.toggle('dusk', state.look !== 'light');
  map?.setLook(state.look, state.fog);
}
function mapTime() {
  const slider = $<HTMLInputElement>('#slider');
  $('#time').textContent = clock(Math.floor(minute));
  slider.style.setProperty('--at', (100 * (minute - +slider.min)) / (+slider.max - +slider.min) + '%');
  slider.setAttribute('aria-valuetext', clock(minute));
  const r = shownRound();
  const chosen = r ? (r.sit?.spot.id ?? '') : state.spotId;
  const states = new Map(M.spots.map((s) => [s.id, pinState(s, Math.floor(minute), mapDate())]));
  map?.setTime(mapDate(), minute);
  map?.setPins(states, chosen);
  streetPanel();
  if (chosen && !playing && !onWalk)
    $('#mapStatus').textContent =
      spotById(chosen).name + { sunny: ' is sunny', shaded: ' is shaded', low: ' is sunny, low confidence' }[states.get(chosen)!];
}
async function openMap() {
  mapChrome();
  if (onWalk) liveTick();
  if (!map && !mapFailed) {
    // Let the loading state paint before the scene is built.
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
    try {
      const { createMap } = await import('./map3d.ts');
      map ??= createMap($('#map3d'), (id) => openSpot(id), streetHooks);
      $('#mapLoad').hidden = true;
    } catch (e) {
      console.error(e);
      mapFailed = true;
      $('#mapLoad').innerHTML = '<span>The 3D map needs WebGL 2. Your plan still works without it.</span>';
    }
  }
  if (screen !== 'map') return;
  const r = shownRound();
  map?.setLayers(state.layers);
  applyLook();
  mapTools();
  if (r) {
    cast = [{ id: ME, label: 'You', color: '#35242f', track: r.track }];
    map?.setLines([{ path: r.path, color: '#e59a1f', lit: r.lit }]);
  } else {
    const p = current();
    const lines = p.arrivals.map((a) => ({ path: a.route, color: colorOf(a.friend) }));
    cast = p.arrivals.map((a) => ({
      id: a.friend.id,
      label: state.alone ? 'You' : a.friend.name.trim().slice(0, 1).toUpperCase(),
      color: state.alone ? '#35242f' : colorOf(a.friend),
      track: M.trackFor(a, p, request()),
    }));
    // The figure you follow is the first one.
    const mine = cast.findIndex((a) => a.id === (state.alone ? ME : state.you));
    if (mine > 0) cast.unshift(...cast.splice(mine, 1));
    map?.setLines(state.mode === 'run' && !state.alone ? [...lines, { path: M.parkLoop, color: '#ffc14d' }] : lines);
  }
  map?.setActors(cast);
  mapTime();
  map?.show(true);
  map?.setFollow(walkView);
  map?.focus(r ? r.path : []);
  if (playing || onWalk) startClock();
}

/* One clock drives both the preview and a walk in progress. */
let clockOn = false,
  clockLast = 0,
  liveLast = 0;
function startClock() {
  if (clockOn) return;
  clockOn = true;
  clockLast = performance.now();
  requestAnimationFrame(beat);
}
function beat(now: number) {
  const run = screen === 'map' && (playing || onWalk);
  if (!run) {
    clockOn = false;
    return;
  }
  requestAnimationFrame(beat);
  const dt = Math.min(0.25, (now - clockLast) / 1000);
  clockLast = now;
  if (onWalk) {
    if (now - liveLast < 200) return;
    liveLast = now;
    return liveTick();
  }
  const starts = Math.min(...cast.map((a) => a.track.t[0])),
    ends = Math.max(...cast.map((a) => a.track.t[a.track.t.length - 1]));
  if (minute < starts || minute >= ends) minute = starts;
  let rate = (ends - starts) / 18;
  if (walkView) {
    // At street level, move at a steady 8 metres a second and hurry through the sitting.
    const a = M.trackAt(cast[0].track, minute);
    const b = M.trackAt(cast[0].track, minute + 0.2);
    rate = a.moving && b.metres > a.metres ? 8 / ((b.metres - a.metres) / 0.2) : 2.5;
  }
  minute += rate * dt;
  if (minute >= ends) {
    minute = ends;
    playing = false;
    mapTools();
  }
  $<HTMLInputElement>('#slider').value = String(minute);
  mapTime();
}
function setPlaying(on: boolean) {
  playing = on;
  mapTools();
  if (on) startClock();
}

/* A walk in progress. Position is worked out from the pace, not from GPS. */
const walked = () => {
  const l = state.live!;
  return ((l.paused ?? Date.now()) - l.started - l.idle) / 60000;
};
let liveDone = false;
function liveTick() {
  const r = liveRound();
  if (!state.live || !r) return endWalk();
  const l = state.live;
  minute = Math.min(r.back, l.leave + walked());
  const at = M.trackAt(r.track, minute);
  const part = r.strip.find((s) => s.end > minute);
  let t = l.leave;
  const leg = r.legs.find((x) => (t += x.minutes) > minute) ?? r.legs[r.legs.length - 1];
  // Cue the next real change, not a lamp post's worth of shade.
  const turn = r.strip.find((s) => s.start > minute && s.lit !== part?.lit && s.end - s.start >= 0.75);
  const left = turn ? Math.ceil(turn.start - minute) : 0;
  const sunLeft = r.strip.some((s) => s.end > minute && s.lit);
  const cue = minute >= r.back
    ? 'You are back'
    : !sunLeft
      ? 'No more direct sun on this route'
      : !turn
        ? part!.lit ? 'Mostly sunny all the way back' : 'Mostly shade from here'
        : `${part!.lit ? 'Shade' : 'Sun'} in about ${left} min`;
  const put = (id: string, text: string) => {
    if ($(id).textContent !== text) $(id).textContent = text;
  };
  const secs = Math.floor((minute - l.leave) * 60);
  put('#liveTime', Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0'));
  put('#liveLeg', leg.name);
  put('#liveCue', cue);
  put('#liveMetres', km(at.metres));
  put('#liveSun', Math.round(M.sunSoFar(r, minute)) + ' min');
  put('#liveBack', clock(Math.ceil(r.back + (Date.now() - l.started) / 60000 - walked())));
  $('#liveCueBox').classList.toggle('sunny', !!part?.lit);
  $('#liveStrip').innerHTML = stripBar(r, minute);
  const pause = $('#livePause');
  const word = l.paused ? 'Resume' : 'Pause';
  if (pause.dataset.word !== word) {
    pause.dataset.word = word;
    pause.innerHTML = icon(l.paused ? 'play' : 'pause') + word;
  }
  mapTime();
  if (minute >= r.back && !liveDone) {
    liveDone = true;
    finishSheet();
  }
}
function finishSheet() {
  const r = liveRound()!;
  const at = M.trackAt(r.track, minute);
  const time = Math.round(minute - state.live!.leave);
  sheet(
    minute >= r.back ? 'Back home' : 'Finish here?',
    `<dl class="facts done"><div><dt>Distance</dt><dd>${km(at.metres)}</dd></div><div><dt>Time</dt><dd>${M.duration(time)}</dd></div><div><dt>In the sun</dt><dd>${Math.round(M.sunSoFar(r, minute))} min</dd></div></dl>
    <p class="muted">Estimated from your pace and a clear sky.</p>
    <div class="actions">${minute >= r.back ? '' : '<button class="line" data-act="close">Keep going</button>'}<button class="main" data-act="end">Finish</button></div>`,
  );
}
function endWalk() {
  state.live = null;
  onWalk = false;
  walkView = false;
  go('setup');
}

/* -------------------------------------------------------------- navigation */

const views: Record<Exclude<Screen, 'map'>, () => string> = {
  setup: setupScreen,
  spot: spotScreen,
  plan: planScreen,
  late: lateScreen,
  short: shortScreen,
  round: roundScreen,
};
function render(keepScroll = false) {
  save();
  $('#mapScreen').hidden = screen !== 'map';
  $('#screen').hidden = screen === 'map';
  $('#phone').dataset.screen = screen;
  if (screen === 'map') return void openMap();
  map?.show(false);
  const top = $('#screen').scrollTop;
  $('#screen').innerHTML = views[screen]();
  $('#screen').scrollTop = keepScroll ? top : 0;
  if (screen === 'plan' || screen === 'round') drawRoute();
}
function drawRoute() {
  const canvas = document.querySelector<HTMLCanvasElement>('#route');
  if (!canvas) return;
  if (screen === 'round') {
    const r = round()!;
    drawMap(canvas, [{ path: r.path, color: '#35242f', lit: r.lit }], null);
    return;
  }
  const p = current();
  const at = drawMap(
    canvas,
    p.arrivals.map((a) => ({ path: a.route, color: colorOf(a.friend) })),
    p.spot.p,
    state.mode === 'run' && !state.alone ? M.parkLoop : undefined,
  )!;
  $('#routePin').style.transform = `translate(${at[0]}px,${at[1]}px)`;
}
function go(to: Screen) {
  leaveStreet();
  $('#looks').hidden = true;
  if (to !== 'map') onWalk = playing = walkView = false;
  if (!onWalk) {
    if (rounding()) {
      if (['plan', 'late', 'short'].includes(to)) to = 'round';
      if (to === 'map' && !round()) to = 'round';
    } else {
      if (to === 'round') to = 'plan';
      if (to !== 'setup' && !state.spotId) to = 'setup';
      if (to === 'late' && !pending) to = 'plan';
      if (to === 'plan' && !current().feasible) to = 'short';
      else if (to === 'short' && current().feasible) to = 'plan';
    }
  }
  screen = to;
  if (location.hash !== '#' + to) history.pushState(null, '', '#' + to);
  render();
}
window.addEventListener('popstate', () => {
  closeSheet();
  const to = location.hash.slice(1) as Screen;
  go(['setup', 'map', 'spot', 'plan', 'late', 'short', 'round'].includes(to) ? to : 'setup');
});
function openSpot(id: string) {
  if (onWalk) return;
  viewing = id;
  cameFrom = screen;
  go('spot');
}
/** Choose the best spot for the current request, then show it on the map. */
function find() {
  onWalk = playing = walkView = false;
  Object.assign(state, { delay: null, delays: {}, taken: [], note: null, shorten: null, checkpoints: null });
  if (rounding()) {
    Object.assign(state.solo, { pick: '', leave: null });
    const r = round();
    if (r) minute = r.leave;
    return go(r ? 'map' : 'round');
  }
  const p = mode() === 'destination' ? M.evaluate(spotById(state.dest), request()) : M.rank(request())[0];
  state.spotId = p.spot.id;
  minute = p.start;
  go('map');
  // A shared group: the backend's planner agrees one plan for everyone.
  if (sharing() && mode() !== 'destination') {
    const groupId = state.cloud!.groupId;
    pushNow()
      .then(() => C.replan(groupId))
      .then((u) => u && usePlan(u, true))
      .catch((e) => toast(C.problem(e)));
  }
}

/* ------------------------------------------------------------ shared group */
// Sharing goes through ./cloud.ts (AppSync + DynamoDB). Each phone keeps its own copy in `state`;
// changes are sent after a short pause and everyone's copy follows the shared one.

/** What to do once sign-in succeeds: share or join. */
let afterSignIn: (() => void) | null = null;
/** An invite link this page was opened with. */
let invite = C.online ? C.takeInvite() : null;
/** The shared group as last received, and the friends this person may change. */
let cloudCopy: C.CloudGroup | null = null;
let stopWatch: (() => void) | null = null;
let pushing = false,
  pushTimer = 0;

const localCopy = (): C.CloudGroup => ({
  name: state.group,
  date: state.date,
  breakMin: state.breakMin,
  mode: state.mode,
  runKm: state.runKm,
  friends: state.friends.map(({ id, name, place, from, until, pace, stepFree, maxWalk }) => ({
    id, name, place, from, until, pace, stepFree, maxWalk: maxWalk ?? null,
  })),
});
const same = (a: C.CloudGroup, b: C.CloudGroup) => JSON.stringify(a) === JSON.stringify(b);

function useCopy(g: C.CloudGroup) {
  Object.assign(state, { group: g.name, date: g.date, breakMin: g.breakMin, mode: g.mode, runKm: g.runKm });
  if (g.friends.length) state.friends = g.friends.map((f) => ({ ...f }));
  if (!state.friends.some((f) => f.id === state.you)) state.you = state.friends[0].id;
  changed();
  store();
  render(true);
}

/** In a shared group: the friend ids this person claimed, and those of them with plan emails off. */
let myRows = new Set<string>();
let emailOff = new Set<string>();
/** In a shared group: friends someone has claimed (people using the app), and the bench version each has seen. */
let claimedIds = new Set<string>();
let seenBy: Record<string, number> = {};

function startWatch() {
  if (!state.cloud || !signedIn || stopWatch) return;
  const groupId = state.cloud.groupId;
  const stopPlans = C.watchPlan(groupId, usePlan, () => {});
  const stopChecks = C.watchChecks(
    groupId,
    (list) => {
      groupChecks = list.flatMap((c) => fromCloud(c) ?? []);
      if (screen === 'spot') render(true);
    },
    () => {},
  );
  const stopGroup = C.watchGroup(
    groupId,
    (snap) => {
      const { mine, inviteCode, emailOff: off, claimed, seen, ...g } = snap;
      myRows = new Set(mine);
      emailOff = new Set(off);
      claimedIds = new Set(claimed);
      seenBy = seen;
      if (screen === 'plan' && same(g, cloudCopy ?? g)) render(true);
      if (state.cloud) state.cloud.link = C.inviteLink(groupId, inviteCode);
      const first = cloudCopy === null;
      cloudCopy = g;
      if (pushing || same(g, localCopy())) return;
      useCopy(g);
      if (!first) toast('The group plan was updated.');
    },
    () => toast('Could not reach the shared group. Your plan still works on this phone.'),
  );
  stopWatch = () => {
    stopPlans();
    stopChecks();
    stopGroup();
  };
}

/* The group's plan, from the backend's planner. Each phone applies the newest one it receives. */
let planAt = '',
  planVersion = 0,
  /** The plan version at which the agreed bench last changed: "Got it" refers to it. */
  spotVersion = 0;
const sharing = () => !!(C.online && signedIn && state.cloud && cloudCopy && !state.alone);
function usePlan(u: C.PlanUpdate, mine = false) {
  // A plan that arrives after a newer one (subscriptions do not promise order) is ignored.
  if (u.version ? u.version <= planVersion : u.at <= planAt) return;
  planVersion = Math.max(planVersion, u.version);
  planAt = u.at;
  spotVersion = u.plan.spotVersion ?? spotVersion;
  const p = u.plan;
  const lateId = p.late?.friendId ?? Object.keys(p.delays)[0];
  const moved = p.reason === 'taken' && p.taken;
  Object.assign(state, {
    spotId: p.spot ?? state.spotId,
    delay: lateId ? { id: lateId, min: p.delays[lateId] } : null,
    delays: { ...p.delays },
    taken: p.takenSpots ?? state.taken,
    note: moved && p.spot ? { spotId: p.spot, text: firstSentences(p.plan.explanation) } : state.note,
    shorten: null,
    // The backend plans from home: it does not know where anyone is on the way.
    checkpoints: null,
  });
  store();
  if (['map', 'plan', 'late', 'short', 'spot'].includes(screen)) {
    if (state.spotId) minute = current().start;
    render(true);
  }
  if (moved) {
    const who = state.friends.find((f) => f.id === p.taken!.by);
    const said = who ? (who.id === state.you ? 'You said' : esc(who.name) + ' says') : 'Someone says';
    toast(`${said} ${spotById(p.taken!.spot).the} is taken. ${p.spot ? 'Moved to ' + spotById(p.spot).the + '.' : 'No other bench fits.'}`);
    if (!p.spot) sheet('No other bench fits', `<p>${esc(p.plan.explanation)}</p><div class="actions"><button class="main" data-act="close">OK</button></div>`);
  } else if (p.reason === 'late' && p.late) {
    const who = state.friends.find((f) => f.id === p.late!.friendId);
    const where = p.spot ? spotById(p.spot).the : 'no bench';
    toast(`${who ? who.name : 'Someone'} is running late. ${p.plan.changed ? 'Moved to' : 'Still meeting at'} ${where}.`);
  } else if (!mine && p.spot && p.plan.status === 'ok') toast('The group plan: ' + spotById(p.spot).name);
}

/** A request to the group is on its way: a second tap waits for it instead of sending again. */
let sending = false;
/** After a refusal (the plan had moved on), show the group's latest plan. */
function refreshPlan() {
  if (!state.cloud) return;
  C.latestPlan(state.cloud.groupId).then((u) => u && usePlan(u), () => {});
}

/** "Who has seen this bench": ticks for people using the app, and "Got it" for your own row. */
function seenRows() {
  if (!sharing() || !spotVersion) return '';
  // Your own claimed rows (whoever made the group also owns the rows of friends not using the app yet).
  const mineToAck = [...myRows].filter((id) => claimedIds.has(id) && (seenBy[id] ?? 0) < spotVersion);
  const rows = state.friends.map((f) => {
    const on = claimedIds.has(f.id);
    const seen = on && (seenBy[f.id] ?? 0) >= spotVersion;
    const status = !on ? 'Not on the app' : seen ? 'Seen' : 'Not yet';
    return `<li class="${seen ? 'seen' : ''}"><i style="background:${colorOf(f)}"></i><b>${nameOf(f)}</b><span>${seen ? icon('check', 'gold') : ''}${status}</span></li>`;
  });
  return `<h2>Who has seen this bench</h2>
      <ul class="seen-list">${rows.join('')}</ul>
      ${mineToAck.length ? `<div class="actions"><button class="main" data-act="ack">${icon('check')}Got it</button></div>` : ''}`;
}

function schedulePush() {
  if (!state.cloud || !cloudCopy || !signedIn || state.alone) return;
  clearTimeout(pushTimer);
  pushTimer = window.setTimeout(pushNow, 700);
}
async function pushNow() {
  if (!state.cloud || !cloudCopy || pushing) return;
  const now = localCopy();
  if (same(now, cloudCopy)) return;
  pushing = true;
  try {
    await C.pushGroup(state.cloud.groupId, cloudCopy, now);
    cloudCopy = now;
  } catch (e) {
    toast(C.problem(e));
    useCopy(cloudCopy);
  } finally {
    pushing = false;
  }
}

async function shareNow() {
  if (state.cloud) return shareSheet();
  if (state.alone) {
    state.alone = false;
    render(true);
  }
  toast('Sharing the group…');
  try {
    state.cloud = await C.shareGroup(localCopy(), state.you);
    store();
    startWatch();
    render(true);
    shareSheet();
  } catch (e) {
    toast(C.problem(e));
  }
}
function shareSheet() {
  sheet(
    'Invite friends',
    `<p>Send this link to your friends. They sign in, then tap their name. Everyone then sees the same plan.</p>
    <label>Invite link<input id="inviteLink" readonly value="${esc(state.cloud?.link ?? '')}" /></label>
    <p class="muted">Only people with this link can join. Each person can change only their own details.</p>
    <div class="actions"><button class="line" data-act="share-leave">Stop sharing here</button><button class="main" data-act="share-copy">Copy link</button></div>
    ${C.emails
      ? `<form id="inviteForm" class="address"><label>Or email the link to a friend<input name="email" type="email" required autocomplete="off" placeholder="Their email address" /></label>
    <button class="soft">Send invite</button><p class="muted" role="status"></p></form>`
      : ''}`,
  );
}

async function sendInvite(form: HTMLFormElement) {
  const input = form.querySelector<HTMLInputElement>('[name=email]')!;
  const note = form.querySelector<HTMLElement>('[role=status]')!;
  const button = form.querySelector<HTMLButtonElement>('button')!;
  if (!state.cloud) return;
  button.disabled = true;
  note.textContent = 'Sending…';
  try {
    await C.inviteByEmail(state.cloud.groupId, input.value.trim());
    note.textContent = `Sent to ${input.value.trim()}.`;
    input.value = '';
  } catch (e) {
    note.textContent = C.problem(e);
  }
  button.disabled = false;
}

let joining: { groupId: string; name: string; members: C.JoinMember[] } | null = null;
async function joinNow() {
  if (!invite) return;
  const { groupId, code } = invite;
  invite = null;
  try {
    joining = { ...(await C.joinGroup(groupId, code)), groupId };
    whoSheet();
  } catch (e) {
    sheet('Join a group', `<p>${esc(C.problem(e))}</p><div class="actions"><button class="main" data-act="close">Close</button></div>`);
  }
}
function whoSheet(note = '') {
  const j = joining!;
  sheet(
    'Which one are you?',
    `<p>You joined <b>${esc(j.name)}</b>. Tap your name.</p>
    <div class="people">${j.members
      .map((m) => `<button data-act="claim" data-v="${m.id}"${m.claimed ? ' disabled' : ''}>${esc(m.name)}${m.claimed ? ' (taken)' : ''}</button>`)
      .join('')}</div>
    <p class="error" role="alert">${esc(note)}</p>
    <div class="actions"><button class="line" data-act="claim" data-v="">I am not on the list</button></div>`,
  );
}
async function claimNow(memberId: string) {
  const j = joining;
  if (!j) return;
  try {
    let you = '';
    if (memberId) {
      const r = await C.claimMember(j.groupId, memberId);
      you = r.members.find((m) => m.id === memberId)?.friendId ?? '';
    }
    joining = null;
    stopWatch?.();
    stopWatch = null;
    cloudCopy = null;
    state.cloud = { groupId: j.groupId, link: '' };
    state.alone = false;
    if (you) state.you = you;
    store();
    startWatch();
    closeSheet();
    go('setup');
    toast('You joined ' + j.name);
  } catch (e) {
    whoSheet(C.problem(e));
  }
}

/* ------------------------------------------------------------------ sheets */

let opener: HTMLElement | null = null;
function sheet(title: string, body: string) {
  if ($('#sheet').hidden) opener = document.activeElement as HTMLElement;
  $('#sheet').innerHTML =
    `<div class="scrim" data-act="close"></div><div class="panel" role="dialog" aria-modal="true" aria-label="${title}" tabindex="-1">
    <header><h2>${title}</h2><button class="round" data-act="close" aria-label="Close">${icon('close')}</button></header>${body}</div>`;
  $('#sheet').hidden = false;
  $('#sheet .panel').focus();
}
function closeSheet() {
  if ($('#sheet').hidden) return;
  $('#sheet').hidden = true;
  $('#sheet').innerHTML = '';
  if (opener?.isConnected) opener.focus();
}

let draft: M.Friend | null = null;

/* Address search in the friend sheet (Amazon Location, through ./cloud.ts). */
let found: { label: string; lon: number; lat: number; off: number }[] | null = null;
let searchNote = '';
function addressSearch() {
  return `<div class="address"><label>Or search for an address<input name="address" type="search" maxlength="120" autocomplete="street-address" placeholder="House, street or landmark" /></label>
    <button type="button" class="soft" data-act="address-search">Search</button>
    ${searchNote ? `<p class="muted">${esc(searchNote)}</p>` : ''}
    ${found
      ? `<div class="results">${found
          .map((r, i) =>
            r.off <= M.MAX_OFF_STREET_M
              ? `<button type="button" class="soft" data-act="address-pick" data-v="${i}">${esc(r.label)}</button>`
              : `<button type="button" class="soft" disabled>${esc(r.label)}<small>Outside the mapped area</small></button>`,
          )
          .join('')}</div>`
      : ''}</div>`;
}
/** The "Email me" box as last ticked in the open friend sheet, or null before it is touched. */
let emailWanted: boolean | null = null;
/** Keeps what was typed in the friend sheet before it is drawn again. */
function keepDraft() {
  const form = document.querySelector<HTMLFormElement>('#friendForm');
  if (!form || !draft) return;
  const data = new FormData(form);
  if (form.querySelector('[name=emailMe]')) emailWanted = data.has('emailMe');
  const time = (k: string, was: number) => {
    const [h, m] = String(data.get(k) ?? '').split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : was;
  };
  draft = {
    ...draft,
    name: String(data.get('name') ?? draft.name),
    place: String(data.get('place') ?? draft.place),
    from: time('from', draft.from),
    until: time('until', draft.until),
    pace: (data.get('pace') as M.Pace) ?? draft.pace,
    stepFree: data.has('stepFree'),
    maxWalk: data.has('maxWalk') ? Number(data.get('maxWalk')) || null : draft.maxWalk,
  };
}
async function searchAddress() {
  const text = document.querySelector<HTMLInputElement>('#friendForm [name=address]')?.value.trim() ?? '';
  keepDraft();
  if (text.length < 3) {
    searchNote = 'Type at least 3 letters.';
    found = null;
    return friendSheet();
  }
  searchNote = 'Searching…';
  found = null;
  friendSheet();
  try {
    const list = await C.searchPlaces(text);
    found = list.map((r) => ({ ...r, off: M.offStreetM(r.lon, r.lat) }));
    searchNote = found.length ? 'Tap the right one.' : 'Nothing found near the parks. Try a street name or landmark.';
  } catch (e) {
    searchNote = C.problem(e);
  }
  friendSheet();
}
const toTime = (m: number) => [Math.floor(m / 60), m % 60].map((n) => String(n).padStart(2, '0')).join(':');
function friendSheet() {
  const f = draft!;
  const exists = state.friends.some((x) => x.id === f.id);
  sheet(
    exists ? 'Edit friend' : 'Add friend',
    `<form id="friendForm">
      <label>Name<input name="name" required maxlength="20" autocomplete="off" value="${esc(f.name)}" /></label>
      <label>Starting from<select name="place">${[...M.places.map((p) => p.name), ...(M.isSearched(f.place) ? [f.place] : [])]
        .map((n) => `<option value="${esc(n)}"${n === f.place ? ' selected' : ''}>${esc(M.placeLabel(n))}</option>`)
        .join('')}</select></label>
      ${C.online && signedIn ? addressSearch() : ''}
      <div class="pair"><label>Free from<input name="from" type="time" required value="${toTime(f.from)}" /></label>
      <label>Back by<input name="until" type="time" required value="${toTime(f.until)}" /></label></div>
      <fieldset><legend>Walking pace</legend>${(['Leisure', 'Normal', 'Brisk'] as M.Pace[])
        .map((p) => `<label><input type="radio" name="pace" value="${p}"${p === f.pace ? ' checked' : ''} /><span>${p}</span></label>`)
        .join('')}</fieldset>
      <label>Comfortable walk<select name="maxWalk"><option value="">No limit</option>${M.WALK_LIMITS.map((n) => `<option value="${n}"${f.maxWalk === n ? ' selected' : ''}>Up to ${n} min each way</option>`).join('')}</select></label>
      <label class="toggle"><span>Step-free route<small>Only paths checked as step-free</small></span><input type="checkbox" name="stepFree"${f.stepFree ? ' checked' : ''} /></label>
      ${C.emails && sharing() && myRows.has(f.id) && f.id === state.you
        ? `<label class="toggle"><span>Email me<small>When the meeting moves, and when it is time to leave</small></span><input type="checkbox" name="emailMe"${emailWanted ?? !emailOff.has(f.id) ? ' checked' : ''} /></label>`
        : ''}
      <p class="error" role="alert"></p>
      <div class="actions">${exists && state.friends.length > 1 ? '<button type="button" class="line" data-act="remove">Remove</button>' : ''}<button class="main">Save</button></div></form>`,
  );
}
/* Sign-in (Amazon Cognito, through ./cloud.ts). Only offered when the app was built with a backend. */
let signedIn: string | null = null;
type AccountStep = 'in' | 'new' | 'confirm' | 'signed' | 'code-email' | 'code' | 'password';
let pendingLogin = { email: '', password: '' };
/** Which emailed code is pending: a sign-in code or a new account's code. */
let codeKind: 'signin' | 'signup' = 'signin';
function accountSheet(step: AccountStep, note = '') {
  // With email set up, signing in is by emailed code; a password stays one tap away.
  if (step === 'in' && C.emails) step = 'code-email';
  if (step === 'password') step = 'in';
  const email = esc(pendingLogin.email);
  const fields = `<label>Email<input name="email" type="email" required autocomplete="email" value="${email}" /></label>
      <label>Password<input name="password" type="password" required minlength="8" autocomplete="${step === 'new' ? 'new-password' : 'current-password'}" /></label>`;
  const body = {
    'code-email': `<form id="accountForm" data-step="code-email">
      <label>Your email<input name="email" type="email" required autocomplete="email" value="${email}" /></label>
      <p class="muted">We email you a code. No password needed. Signing in lets your group share one plan.</p>
      <p class="error" role="alert">${note}</p>
      <div class="actions"><button type="button" class="line" data-act="account-password">Use a password</button><button class="main">Email me a code</button></div></form>`,
    code: `<form id="accountForm" data-step="code">
      <p>We sent a code to <b>${email}</b>. Enter it here. It may take a minute to arrive.</p>
      <label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" required maxlength="8" /></label>
      <p class="error" role="alert">${note}</p>
      <div class="actions"><button type="button" class="line" data-act="account-in">Send a new code</button><button class="main">Sign in</button></div></form>`,
    in: `<form id="accountForm" data-step="in">${fields}
      <p class="muted">Signing in lets your group share one plan. Planning still works without it.</p>
      <p class="error" role="alert">${note}</p>
      <div class="actions"><button type="button" class="line" data-act="account-new">Create account</button><button class="main">Sign in</button></div>
      ${C.emails ? '<button type="button" class="soft wide" data-act="account-in">Email me a code instead</button>' : ''}</form>`,
    new: `<form id="accountForm" data-step="new">${fields}
      <p class="muted">At least 8 characters. We email you a code to confirm the address.</p>
      <p class="error" role="alert">${note}</p>
      <div class="actions"><button type="button" class="line" data-act="account-in">I have an account</button><button class="main">Create account</button></div></form>`,
    confirm: `<form id="accountForm" data-step="confirm">
      <p>We sent a code to <b>${email}</b>. Enter it here.</p>
      <label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" required maxlength="8" /></label>
      <p class="error" role="alert">${note}</p>
      <div class="actions"><button class="main">Confirm</button></div></form>`,
    signed: `<p>Signed in as <b>${esc(signedIn ?? '')}</b>.</p>
      <div class="actions"><button class="line" data-act="close">Close</button><button class="main" data-act="sign-out">Sign out</button></div>`,
  }[step];
  sheet({ in: 'Sign in', new: 'Create account', confirm: 'Check your email', signed: 'Your account', 'code-email': 'Sign in', code: 'Check your email', password: 'Sign in' }[step], body);
}
async function submitAccount(form: HTMLFormElement) {
  const data = new FormData(form);
  const step = form.dataset.step as AccountStep;
  const button = form.querySelector<HTMLButtonElement>('.main')!;
  button.disabled = true;
  try {
    if (step === 'code-email') {
      pendingLogin = { email: String(data.get('email')).trim().toLowerCase(), password: '' };
      codeKind = await C.sendCode(pendingLogin.email);
      return accountSheet('code');
    } else if (step === 'code') {
      await C.enterCode(pendingLogin.email, String(data.get('code')).trim(), codeKind);
    } else if (step === 'confirm') {
      await C.confirm(pendingLogin.email, String(data.get('code')).trim(), pendingLogin.password);
    } else {
      pendingLogin = { email: String(data.get('email')).trim().toLowerCase(), password: String(data.get('password')) };
      const next = step === 'new' ? await C.register(pendingLogin.email, pendingLogin.password) : await C.logIn(pendingLogin.email, pendingLogin.password);
      if (next === 'confirm') return accountSheet('confirm');
    }
    signedIn = (await C.account()) ?? pendingLogin.email;
    pendingLogin = { email: signedIn, password: '' };
    closeSheet();
    if (screen === 'setup') render(true);
    toast('Signed in as ' + signedIn);
    const next = afterSignIn;
    afterSignIn = null;
    if (next) next();
    else startWatch();
  } catch (e) {
    form.querySelector('.error')!.textContent = C.problem(e);
    button.disabled = false;
  }
}

/* Installing the app on a phone (./install.ts). "Not now" hides the button until the app is opened again. */
let installLater = false;
function appleSheet() {
  sheet(
    'Add GoldenHour to your Home Screen',
    `<ol class="steps">
      <li>Tap ${icon('share')}<b>Share</b> at the bottom of Safari.</li>
      <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
      <li>Tap <b>Add</b>. GoldenHour then opens full screen from its own icon, even with no signal.</li>
    </ol>
    <p class="muted">This works in Safari. In another browser, open this page in Safari first.</p>
    <div class="actions"><button class="line" data-act="install-later">Not now</button><button class="main" data-act="close">OK</button></div>`,
  );
}

let late: M.Delay = { id: '', min: 6 };
function lateSheet() {
  sheet(
    state.alone ? 'Running late?' : "Who's running late?",
    `<div class="people"${state.alone ? ' hidden' : ''}>${crew()
      .map((f) => `<button data-act="late-who" data-v="${f.id}" aria-pressed="${f.id === late.id}">${monogram(f)}${nameOf(f)}</button>`)
      .join('')}</div>
    <div class="stepper"><button class="round" data-act="late-min" data-v="-1" aria-label="One minute less">${icon('minus')}</button>
    <output><b>${late.min}</b> min late</output>
    <button class="round" data-act="late-min" data-v="1" aria-label="One minute more">${icon('plus')}</button></div>
    <p class="muted">${sharing() ? 'Everyone in the group will see this, and the plan will change if it needs to.' : "This is a simulation. GoldenHour does not track anyone's location."}</p>
    <div class="actions"><button class="main" data-act="late-check">${sharing() ? 'Tell the group' : 'Check the plan'}</button></div>`,
  );
}
const reportSpot = () => (screen === 'spot' ? spotById(viewing) : spotById(state.spotId));
const reportMinute = () => (screen === 'spot' ? minute : current().start);
/* ------------------------------------------------------------- sun checks */
// "Is this bench in the sun right now?" Each answer is kept with the prediction for that minute
// (M.makeCheck), so people can see how often the predictions are right. In a shared group the
// backend sets the time and the prediction, and the group's members see each other's checks.

/** The shared group's checks, as the app's SunCheck (the app's bench ids). */
let groupChecks: (M.SunCheck & { id: string })[] = [];
const fromCloud = (c: C.CloudCheck) => {
  const s = M.spots.find((x) => x.spotId === c.spotId);
  return s ? { ...c, spotId: s.id } : null;
};
const allChecks = (): M.SunCheck[] => {
  const seen = new Set<string>();
  return [...(state.cloud ? groupChecks : []), ...state.checks].filter((c) => {
    const key = [c.spotId, c.date, c.minute, c.saw].join('|');
    return !seen.has(key) && !!seen.add(key);
  });
};
const tally = (t: { match: number; miss: number; close: number }) => {
  const judged = t.match + t.miss;
  const close = t.close ? `${judged ? ', ' : ''}${t.close} too close to call` : '';
  return (judged ? `${t.match} of ${judged} matched the prediction` : '') + close;
};
function checkLink(s: M.Spot) {
  const t = M.checkSummary(allChecks().filter((c) => c.spotId === s.id));
  return t.total
    ? `<button class="link" data-act="checks">${icon('check')}<span>Sun checks here<small>${tally(t)}</small></span>${icon('right')}</button>`
    : '';
}
const thanks = (c: M.SunCheck) => {
  const v = M.verdict(c);
  return v === 'match'
    ? `Thanks. ${c.saw === 'sun' ? 'Sunny' : 'Shade'}, as predicted.`
    : v === 'miss'
      ? `Thanks. The prediction said ${c.predicted}, so this is noted as a miss.`
      : `Thanks. A change was predicted at ${clock(c.edgeAt!)}, so this one is too close to call.`;
};
function checkSheet() {
  const s = reportSpot();
  const today = M.bengaluruNow();
  const [rise, set] = M.daylight(today.date);
  // The old "report shade", for trying a plan ahead of time. It stays on this phone.
  const practice = `<p class="muted try">Planning ahead? <button data-act="report-yes">Mark ${s.the} shaded at ${clock(reportMinute())}</button> to see how the plan changes. This stays on this phone.</p>`;
  sheet(
    'Check the sun',
    today.minute >= rise && today.minute <= set
      ? `<p>Are you at ${s.the}? Is it in direct sun right now, at ${clock(today.minute)}?</p>
    <div class="actions"><button class="line" data-act="check-yes" data-v="shade">${icon('flag')}In shade</button><button class="main" data-act="check-yes" data-v="sun">${icon('sun')}Sunny</button></div>
    <p class="muted">Your answer is kept with the prediction for this minute. ${sharing() ? 'Your group sees it.' : 'It stays on this phone.'}</p>${practice}`
      : `<p>Sun checks are made at a bench in daylight. It is ${clock(today.minute)} now.</p>${practice}`,
  );
}
function checksSheet() {
  const list = allChecks();
  if (!list.length)
    return sheet(
      'Prediction checks',
      `<p>No checks yet.</p><p>At a bench, tap <b>Check the sun</b> and say whether it is sunny or in shade. Each check is kept with the prediction for that minute, so you can see how often the predictions are right.</p>
      <p class="muted">Checks within ${M.CLOSE_MIN} minutes of a predicted change between sun and shade are too close to call.</p>`,
    );
  const sum = M.checkSummary(list);
  const block = (s: M.Spot) => {
    const mine = list.filter((c) => c.spotId === s.id).sort((a, b) => (a.date + clock(a.minute) < b.date + clock(b.minute) ? 1 : -1));
    const date = mine[0].date;
    const [rise, set] = M.daylight(date);
    const pos = (m: number) => Math.min(100, Math.max(0, (100 * (m - rise)) / (set - rise)));
    const windows = M.modelWindows(s, date);
    const dots = mine
      .filter((c) => c.date === date)
      .map((c) => `<em class="${M.verdict(c)}" style="left:${pos(c.minute)}%" title="${clock(c.minute)}: saw ${c.saw}"></em>`)
      .join('');
    const word = { match: 'Matched', miss: "Didn't match", close: 'Too close to call' };
    return `<section class="checks"><h3>${s.name}<small>${tally(sum.bySpot.get(s.id)!)}</small></h3>
      <p class="muted">Predicted sun, ${dayName(date).toLowerCase() === 'today' ? 'today' : dayName(date)}:</p>
      <div class="timeline" role="img" aria-label="Predicted sun ${windows.map((w) => clock(w.startMin) + ' to ' + clock(w.endMin)).join(', ') || 'at no time'}">
        ${windows.map((w) => `<i style="left:${pos(w.startMin)}%;width:${pos(w.endMin) - pos(w.startMin)}%"></i>`).join('')}${dots}</div>
      <div class="marks"><span class="start" style="left:0">${clock(rise)}</span><span class="end" style="left:100%">${clock(set)}</span></div>
      <ul class="checklist">${mine
        .slice(0, 6)
        .map((c) => {
          const v = M.verdict(c);
          const edge = v !== 'match' && c.edgeAt !== null ? ` · change predicted at ${clock(c.edgeAt)}` : '';
          return `<li class="${v}"><i></i><span><b>${dayName(c.date)}, ${clock(c.minute)}</b>Saw ${c.saw}, predicted ${c.predicted}${edge}</span><em>${word[v]}</em></li>`;
        })
        .join('')}</ul></section>`;
  };
  sheet(
    'Prediction checks',
    `<p class="tally"><b>${tally(sum)}</b></p>
    <p class="muted">${sum.total} ${sum.total === 1 ? 'check' : 'checks'}. Each is what someone saw at a bench, next to the prediction for that minute. Checks within ${M.CLOSE_MIN} minutes of a predicted change are too close to call. A few checks prove little either way.</p>
    ${M.spots.filter((s) => sum.bySpot.has(s.id)).map(block).join('')}
    <div class="actions"><button class="main" data-act="checks-csv">${icon('out')}Download as CSV</button></div>
    <p class="muted">${state.cloud ? "Your group's checks are seen only by its members." : 'Checks stay on this phone.'}</p>`,
  );
}
function takenSheet() {
  const s = spotById(state.spotId);
  const all = state.alone ? 'you' : 'everyone';
  sheet(
    'Bench taken?',
    `<p>Is ${s.the} taken? GoldenHour finds the free bench with the least extra walking that still gives ${all} the full ${state.shorten ?? state.breakMin} minutes of sun.</p>
    <p class="muted">${state.alone ? 'You walk over from ' + s.the + '.' : 'Anyone already there walks over from it. ' + (sharing() ? 'Everyone in the group gets the new plan.' : '')}</p>
    <div class="actions"><button class="line" data-act="close">Cancel</button><button class="main" data-act="taken-yes">${icon('bench')}Find another bench</button></div>`,
  );
}
function timesSheet() {
  // Someone already late cannot make an earlier time, and nobody can meet in the past.
  const today = M.bengaluruNow();
  const list = M.otherTimes(
    spotById(state.spotId),
    request({ delay: null, breakMin: state.breakMin }),
    (shift, leave) => (!state.delay || shift > 0) && (state.date !== today.date || leave >= today.minute),
  );
  sheet(
    'Pick another time',
    list.length
      ? `<p>Times ${dayName(state.date).toLowerCase() === 'today' ? 'today' : 'that day'} with the full ${state.breakMin} min at ${spotById(state.spotId).the}. ${state.alone ? 'Your free time moves with it.' : "Everyone's window moves by the same amount."}</p>
      <ul class="times">${list
        .map(
          ({ shift, plan }) =>
            `<li><button data-act="shift" data-v="${shift}"><b>${clock(plan.start)} – ${clock(plan.end)}</b><small>${M.duration(Math.abs(shift))} ${shift > 0 ? 'later' : 'earlier'}</small>${icon('right')}</button></li>`,
        )
        .join('')}</ul>`
      : `<p>No other time that day gives ${state.alone ? 'you' : 'this group'} the full break. Try a shorter break or wider time windows.</p><div class="actions"><button class="main" data-act="go" data-v="setup">${state.alone ? 'Change my plan' : 'Edit the group'}</button></div>`,
  );
}
function layersSheet() {
  const row = (k: keyof Layers, name: string, note: string) =>
    `<label class="toggle"><span>${name}<small>${note}</small></span><input type="checkbox" data-layer="${k}"${state.layers[k] ? ' checked' : ''} /></label>`;
  sheet(
    'Map layers',
    row('sunPath', 'Sun path', 'The arc of the sun for this day') +
      row('benches', 'All 67 benches', 'Every bench mapped in the park') +
      row('trees', 'Trees', 'Illustrative. Hide them to see building shade') +
      row('edge', 'Park boundary', 'Outline of Swabhiman Park') +
      (WALK
        ? `<a class="link" href="GoldenHour-Walk.html" target="_blank" rel="noopener">${icon('walk')}<span>Walk the park<small>Open the immersive 3D walk</small></span>${icon('right')}</a>`
        : '') +
      `<button class="link" data-act="checks">${icon('check')}<span>Prediction checks<small>What people saw at the benches, against the prediction</small></span>${icon('right')}</button>` +
      `<button class="link" data-act="credits">${icon('info')}<span>Data and credits<small>Sources and what the model leaves out</small></span>${icon('right')}</button>`,
  );
}
const creditsSheet = () =>
  sheet(
    'Data and credits',
    `<div class="prose"><p>Sun times are clear-sky estimates from building footprints and heights at Swabhiman Park, HSR Layout, Bengaluru. They leave out tree shade, clouds, terrain and sun lower than 5 degrees. Prediction checks (under Map layers) compare them with what people see at the benches. ${
      M.sunSource(state.date) === 'engine'
        ? "Bench sun times for this date come from the team's shadow engine."
        : "The team's shadow engine has not covered this date yet, so bench sun times are the 3D model's own estimate."
    } A walk in progress is placed by your pace, not by GPS.</p>
    <p>Group plans follow the park's mapped opening hours and walking routes on the mapped streets and paths. Starting points such as Maple Hostel are sample locations. Spot names describe real mapped benches. Pictures are renders of the 3D model. A route counts as step-free only once every path on it has been walked and checked, and none has been checked yet. It is not an accessibility survey.</p>
    <p>Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>, ODbL. Building heights from <a href="https://sites.research.google/gr/open-buildings/temporal/" target="_blank" rel="noopener">Google Research Open Buildings 2.5D Temporal</a>, CC BY 4.0. Land cover © <a href="https://esa-worldcover.org/en/data-access" target="_blank" rel="noopener">ESA WorldCover project 2021</a>, CC BY 4.0. Both contain modified Copernicus Sentinel data.</p>
    <p>Pictures use sky panoramas from Poly Haven, CC0. 3D by Three.js, solar position by SunCalc.</p>
    <details><summary>Software licences</summary><pre>${$('#licences').innerHTML}</pre></details></div>`,
  );

/* ----------------------------------------------------------------- actions */

const changed = () => {
  Object.assign(state, { spotId: '', delay: null, shorten: null, checkpoints: null });
  Object.assign(state.solo, { pick: '', leave: null });
};
const tune = (over: Partial<Solo>) => {
  Object.assign(state.solo, over);
  changed();
  render(true);
};
const actions: Record<string, (v: string) => void> = {
  'address-search'() {
    searchAddress();
  },
  'address-pick'(v) {
    const r = found?.[+v];
    if (!r || !draft) return;
    keepDraft();
    draft.place = M.searchedPlace(r.label, r.lon, r.lat);
    found = null;
    searchNote = `Starting from ${r.label}.`;
    friendSheet();
  },
  'group-share'() {
    if (!signedIn) {
      afterSignIn = shareNow;
      return accountSheet('in', 'Sign in first, so your friends can join you.');
    }
    shareNow();
  },
  'share-copy'() {
    const link = state.cloud?.link ?? '';
    navigator.clipboard?.writeText(link).then(
      () => toast('Link copied. Send it to your friends.'),
      () => $<HTMLInputElement>('#inviteLink').select(),
    );
  },
  'share-leave'() {
    stopWatch?.();
    stopWatch = null;
    cloudCopy = null;
    state.cloud = null;
    store();
    closeSheet();
    render(true);
    toast('This phone no longer follows the shared group.');
  },
  claim(v) {
    claimNow(v);
  },
  account: () => accountSheet(signedIn ? 'signed' : 'in'),
  'account-new': () => accountSheet('new'),
  'account-in': () => accountSheet('in'),
  'account-password': () => accountSheet('password'),
  'sign-out'() {
    C.logOut()
      .then(() => {
        signedIn = null;
        stopWatch?.();
        stopWatch = null;
        cloudCopy = null;
        closeSheet();
        if (screen === 'setup') render(true);
        toast('Signed out');
      })
      .catch((e) => toast(C.problem(e)));
  },
  go(v) {
    closeSheet();
    go(v === 'return' ? (cameFrom === 'spot' ? 'map' : cameFrom) : (v as Screen));
  },
  mode(v) {
    if (state.alone) state.solo.mode = v as SoloMode;
    else state.mode = v as M.Mode;
    if (screen === 'map') return find();
    changed();
    render(true);
  },
  length(v) {
    state.breakMin = +v;
    changed();
    render(true);
  },
  km(v) {
    if (state.alone) state.solo.runKm = +v;
    else state.runKm = +v;
    changed();
    render(true);
  },
  who(v) {
    state.alone = v === 'solo';
    if (!state.alone && state.dest === 'any') state.dest = 'lakeside';
    changed();
    render(true);
  },
  'solo-min': (v) => tune({ minutes: +v }),
  'solo-sit': (v) => tune({ sit: +v }),
  'solo-pace': (v) => tune({ pace: v as M.Pace }),
  leave(v) {
    state.solo.leave = +v;
    minute = +v;
    render(true);
  },
  pick(v) {
    Object.assign(state.solo, { pick: v, leave: null });
    minute = round()!.leave;
    render();
  },
  street() {
    if (street !== 'off') return leaveStreet();
    // Already walking along: look around from here.
    if (walkView) return map?.street.enter(map.street.here());
    setPlaying(false);
    $('#looks').hidden = true;
    street = 'pick';
    mapTools();
  },
  photos() {
    street = street === 'photos' ? 'pick' : 'photos';
    mapTools();
  },
  'street-here'() {
    map?.street.enter(shownRound() || !state.spotId ? map.street.here() : spotById(state.spotId).p);
  },
  'street-exit': leaveStreet,
  step(v) {
    if (map && !map.street.step(+v)) toast('The mapped path ends here');
  },
  looks() {
    $('#looks').hidden = !$('#looks').hidden;
    mapTools();
  },
  look(v) {
    state.look = v as Look;
    applyLook();
    save();
  },
  fog() {
    state.fog = !state.fog;
    applyLook();
    save();
  },
  play: () => setPlaying(!playing),
  view() {
    walkView = !walkView;
    if (walkView && !onWalk) {
      const { t } = cast[0].track;
      if (minute < t[0] || minute >= t[t.length - 1]) minute = t[0] + 0.01;
      mapTime();
    }
    mapTools();
    map?.setFollow(walkView);
    if (walkView && !onWalk) setPlaying(true);
  },
  preview() {
    minute = round()!.leave;
    go('map');
    walkView = playing = true;
    mapTools();
    if (map) {
      map.setFollow(true);
      startClock();
    }
  },
  start(v) {
    const t = new Date(Date.now() + 19800000);
    const req = roundRequest();
    const toSpot = v.startsWith('to-');
    state.live = {
      id: v,
      req: {
        ...req,
        date: M.bengaluruNow().date,
        sit: toSpot ? (state.shorten ?? state.breakMin) : req.sit,
        metres: toSpot ? undefined : req.metres,
      },
      started: Date.now(),
      paused: null,
      idle: 0,
      leave: t.getUTCHours() * 60 + t.getUTCMinutes() + t.getUTCSeconds() / 60,
    };
    liveDone = false;
    playing = walkView = false;
    onWalk = true;
    go('map');
  },
  'live-open'() {
    onWalk = true;
    go('map');
  },
  'live-pause'() {
    const l = state.live!;
    if (l.paused) Object.assign(l, { idle: l.idle + Date.now() - l.paused, paused: null });
    else l.paused = Date.now();
    save();
    liveTick();
  },
  'live-end': finishSheet,
  end() {
    closeSheet();
    endWalk();
  },
  you() {
    sheet(
      'Who are you?',
      `<div class="people">${state.friends
        .map((f) => `<button data-act="you-set" data-v="${f.id}" aria-pressed="${f.id === state.you}">${monogram(f)}${esc(f.name)}</button>`)
        .join('')}</div>`,
    );
  },
  'you-set'(v) {
    state.you = v;
    closeSheet();
    render(true);
  },
  friend(v) {
    found = null;
    searchNote = '';
    emailWanted = null;
    draft = { ...state.friends.find((f) => f.id === v)! };
    friendSheet();
  },
  add() {
    const like = state.friends[0];
    const place = M.places.find((p) => !state.friends.some((f) => f.place === p.name)) ?? M.places[0];
    found = null;
    searchNote = '';
    emailWanted = null;
    draft = { ...like, id: 'f' + Date.now(), name: '', place: place.name, pace: 'Normal', stepFree: false };
    friendSheet();
  },
  remove() {
    state.friends = state.friends.filter((f) => f.id !== draft!.id);
    if (!state.friends.some((f) => f.id === state.you)) state.you = state.friends[0].id;
    changed();
    closeSheet();
    render(true);
  },
  plan: () => go('plan'),
  open: openSpot,
  meet() {
    if (rounding()) {
      state.solo.mode = 'destination';
      state.dest = viewing;
      state.spotId = '';
    }
    if (state.spotId !== viewing) Object.assign(state, { spotId: viewing, shorten: null });
    go('plan');
  },
  locate: () => map?.resetView(),
  layers: layersSheet,
  credits: creditsSheet,
  close: closeSheet,
  late() {
    const other = state.alone ? crew()[0] : (state.friends.find((f) => f.id === 'kabir') ?? state.friends[0]);
    late = { id: state.delay?.id ?? other.id, min: state.delay?.min ?? 6 };
    lateSheet();
  },
  'late-who'(v) {
    late.id = v;
    lateSheet();
  },
  'late-min'(v) {
    late.min = Math.min(60, Math.max(1, late.min + +v));
    lateSheet();
    $(`[data-act="late-min"][data-v="${v}"]`).focus();
  },
  'late-check'() {
    pending = { ...late };
    closeSheet();
    if (sharing()) {
      // Tell the group. The planner decides, and every phone moves to its answer.
      if (sending) return toast('Still telling the group…');
      const had = state.delays?.[late.id] ?? (state.delay?.id === late.id ? state.delay.min : 0);
      const added = late.min - had;
      if (added <= 0) return toast('That is no later than before.');
      toast('Telling the group…');
      sending = true;
      C.runningLate(state.cloud!.groupId, late.id, added, had)
        .then((u) => {
          if (!u) return;
          usePlan(u, true);
          go('plan');
        })
        .catch((e) => {
          toast(C.problem(e));
          refreshPlan();
        })
        .finally(() => (sending = false));
      return;
    }
    // Mid-walk replanning: anyone already on the way when this is reported carries on from where they are.
    pendingStops = state.spotId && !state.alone ? M.checkpointsAt(request(), spotById(state.spotId), pending.id) : null;
    const over = { delay: pending, checkpoints: pendingStops?.checkpoints ?? state.checkpoints };
    if (!current(over).feasible && !alternative(over)) {
      Object.assign(state, over);
      return go('short');
    }
    go('late');
  },
  keep() {
    Object.assign(state, { delay: pending, checkpoints: pendingStops?.checkpoints ?? state.checkpoints });
    if (grouped() && pending) state.delays = { ...state.delays, [pending.id]: pending.min };
    const ok = current().feasible;
    go('plan');
    if (ok) toast(state.alone ? 'Your times are updated' : "Everyone's times are updated");
  },
  accept(v) {
    Object.assign(state, { delay: pending, spotId: v, checkpoints: pendingStops?.checkpoints ?? state.checkpoints });
    if (grouped() && pending) state.delays = { ...state.delays, [pending.id]: pending.min };
    go('plan');
    toast('Moved to ' + spotById(v).the);
  },
  shorten() {
    state.shorten = current().sunny;
    go('plan');
    toast('Break shortened to ' + state.shorten + ' min');
  },
  switch() {
    state.spotId = alternative()!.spot.id;
    go('plan');
    toast('Moved to ' + spotById(state.spotId).the);
  },
  times: timesSheet,
  shift(v) {
    if (state.alone) Object.assign(state.solo, { from: state.solo.from + +v, until: state.solo.until + +v });
    else state.friends = state.friends.map((f) => ({ ...f, from: f.from + +v, until: f.until + +v }));
    Object.assign(state, { delay: null, shorten: null, checkpoints: null });
    closeSheet();
    go('plan');
    toast((state.alone ? 'You now arrive at ' : 'Meeting moved to ') + clock(current().meet));
  },
  check: checkSheet,
  checks: checksSheet,
  'checks-csv'() {
    const url = URL.createObjectURL(new Blob([M.checksCsv(allChecks())], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'goldenhour-sun-checks.csv' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  'check-yes'(v) {
    const s = reportSpot();
    const saw = v as M.Seen;
    const today = M.bengaluruNow();
    closeSheet();
    // In shade on the day itself: the bench's sun is hidden for a while, as a shade report does.
    const shade = () => {
      if (saw !== 'shade' || state.date !== today.date) return false;
      const entry = { spotId: s.id, date: today.date, minute: today.minute };
      state.reports = [...state.reports.filter((r) => r.spotId !== s.id || r.date !== today.date), entry];
      return true;
    };
    if (sharing()) {
      const groupId = state.cloud!.groupId;
      C.checkSun(groupId, s.spotId, saw)
        .then((c) => {
          const mine = fromCloud(c);
          if (mine) {
            groupChecks = [...groupChecks.filter((x) => x.id !== mine.id), mine];
            toast(thanks(mine));
          }
          if (!shade()) return render(true);
          // The group's plan counts the shade answer; asking for a plan sends it to every phone.
          if (s.id !== state.spotId) return render(true);
          return C.replan(groupId).then((u) => {
            if (u) usePlan(u, true);
            go('plan');
          });
        })
        .catch((e) => toast(C.problem(e)));
      return;
    }
    const c = M.makeCheck(s, today.date, today.minute, saw);
    state.checks = [...state.checks, c].slice(-500);
    toast(thanks(c));
    if (shade() && screen !== 'spot') go('plan');
    else render(true);
  },
  'report-yes'() {
    const s = reportSpot();
    const entry = { spotId: s.id, date: state.date, minute: reportMinute() };
    state.reports = [...state.reports.filter((r) => r.spotId !== s.id || r.date !== state.date), entry];
    closeSheet();
    if (screen === 'spot') render(true);
    else go('plan');
    toast('Thanks. ' + s.name + ' is marked as shaded');
  },
  taken: takenSheet,
  install() {
    if (I.installOffer() === 'apple') return appleSheet();
    I.promptInstall().then((yes) => {
      if (yes) toast('GoldenHour is on your home screen');
      if (screen === 'setup') render(true);
    });
  },
  'install-later'() {
    installLater = true;
    closeSheet();
    if (screen === 'setup') render(true);
  },
  ack() {
    const ids = [...myRows].filter((id) => claimedIds.has(id) && (seenBy[id] ?? 0) < spotVersion);
    const version = spotVersion;
    seenBy = { ...seenBy, ...Object.fromEntries(ids.map((id) => [id, version])) };
    render(true);
    Promise.all(ids.map((id) => C.acknowledge(id, version)))
      .then(() => toast('Thanks. The group can see you have it.'))
      .catch((e) => toast(C.problem(e)));
  },
  'taken-yes'() {
    closeSheet();
    if (sharing()) {
      if (sending) return toast('Still telling the group…');
      toast('Telling the group…');
      sending = true;
      C.benchTaken(state.cloud!.groupId, spotById(state.spotId).spotId)
        .then((u) => {
          if (!u) return;
          usePlan(u, true);
          go('plan');
        })
        .catch((e) => {
          toast(C.problem(e));
          refreshPlan();
        })
        .finally(() => (sending = false));
      return;
    }
    // On this phone: the person using it is at the bench. On the day itself, "now" is the real time.
    const from = spotById(state.spotId);
    const today = M.bengaluruNow();
    const move = M.benchTaken(request(), from, {
      reporter: state.alone ? ME : state.you,
      now: state.date === today.date ? today.minute : null,
    });
    state.taken = [...new Set([...state.taken, from.spotId])];
    if (!move.to) {
      store();
      return sheet('No other bench fits', `<p>${esc(move.plan.explanation)}</p><div class="actions"><button class="main" data-act="close">OK</button></div>`);
    }
    const delays = { ...state.delays };
    for (const [id, m] of Object.entries(move.added)) delays[id] = (delays[id] ?? 0) + m;
    // Those at the taken bench are now timed from it; an earlier mid-walk checkpoint is behind them.
    const kept = Object.entries(state.checkpoints ?? {}).filter(([id]) => !move.atBench.includes(id));
    Object.assign(state, {
      spotId: move.to.id,
      delays,
      shorten: null,
      checkpoints: kept.length ? Object.fromEntries(kept) : null,
      note: { spotId: move.to.id, text: firstSentences(move.plan.explanation) },
    });
    minute = current().start;
    go('plan');
    toast('Moved to ' + move.to.the);
  },
  'undo-report'() {
    state.reports = state.reports.filter((r) => r.spotId !== viewing || r.date !== state.date);
    render(true);
  },
  bookmark() {
    const on = state.saved.includes(viewing);
    state.saved = on ? state.saved.filter((s) => s !== viewing) : [...state.saved, viewing];
    render(true);
    toast(on ? 'Removed from saved spots' : 'Spot saved on this device');
  },
  async share() {
    const s = spotById(viewing);
    const list = M.sunWindows(s, state.date, state.reports).map((w) => clock(w.startMin) + ' to ' + clock(w.endMin));
    const text = `${s.name}, Swabhiman Park. ${dayName(state.date)}: ${list.length ? 'sunny ' + list.join(' and ') : 'no direct sun'}.`;
    try {
      if (navigator.share) return await navigator.share({ title: 'GoldenHour', text });
      await navigator.clipboard.writeText(text);
      toast('Sun times copied');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast('Sharing is not available here');
    }
  },
};

document.addEventListener('click', (e) => {
  const el = (e.target as Element).closest<HTMLElement>('[data-act]');
  if (!el) return;
  const { act, v } = el.dataset;
  const before = `[data-act="${act}"]` + (v === undefined ? '' : `[data-v="${v}"]`);
  actions[act!](v ?? '');
  // Segmented controls re-render. Put focus back where it was.
  if (['mode', 'length', 'km', 'late-who', 'who', 'solo-min', 'solo-sit', 'solo-pace', 'leave', 'look', 'fog'].includes(act!)) document.querySelector<HTMLElement>(before)?.focus();
});
document.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === 'slider') {
    if (playing) setPlaying(false);
    minute = +el.value;
    mapTime();
  } else if (el.id === 'group') {
    state.group = el.value;
    save();
  }
});
document.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === 'date') {
    if (el.value && el.validity.valid) state.date = el.value;
    changed();
    render(true);
  } else if (el.id === 'soloPlace') {
    tune({ place: el.value });
  } else if (el.id === 'soloStep') {
    tune({ stepFree: el.checked });
  } else if (el.id === 'soloFrom' || el.id === 'soloUntil') {
    const [h, m] = el.value.split(':').map(Number);
    const next = { ...state.solo, [el.id === 'soloFrom' ? 'from' : 'until']: h * 60 + m };
    const bad = !el.value || next.until <= next.from;
    $('#soloError').textContent = bad ? 'The end must be later than the start.' : '';
    if (!bad) {
      Object.assign(state.solo, { from: next.from, until: next.until });
      changed();
      save();
    }
  } else if (el.id === 'dest') {
    state.dest = el.value;
    changed();
    save();
  } else if (el.dataset.layer) {
    state.layers[el.dataset.layer as keyof Layers] = el.checked;
    map?.setLayers(state.layers);
    save();
  }
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  if (form.id === 'accountForm') return void submitAccount(form);
  if (form.id === 'inviteForm') return void sendInvite(form);
  // Enter in the address box searches; it does not save the friend.
  if (form.id === 'friendForm' && (document.activeElement as HTMLInputElement | null)?.name === 'address') return void searchAddress();
  if (form.id !== 'friendForm') {
    if ($('#screen .error')?.textContent) return;
    return find();
  }
  const data = new FormData(form);
  const time = (k: string) => {
    const [h, m] = String(data.get(k)).split(':').map(Number);
    return h * 60 + m;
  };
  const f: M.Friend = {
    ...draft!,
    name: String(data.get('name')).trim(),
    place: String(data.get('place')),
    from: time('from'),
    until: time('until'),
    pace: data.get('pace') as M.Pace,
    stepFree: data.has('stepFree'),
    maxWalk: Number(data.get('maxWalk')) || null,
  };
  const problem = !f.name ? 'Add a name.' : !(f.until > f.from) ? 'Back by must be later than Free from.' : '';
  if (problem) {
    form.querySelector('.error')!.textContent = problem;
    return;
  }
  if (form.querySelector('[name=emailMe]')) {
    const on = data.has('emailMe');
    if (on === emailOff.has(f.id))
      C.setEmailMe(f.id, on).then(
        () => toast(on ? 'We will email you about this plan.' : 'No more plan emails.'),
        (e) => toast(C.problem(e)),
      );
  }
  emailWanted = null;
  const i = state.friends.findIndex((x) => x.id === f.id);
  if (i < 0) state.friends.push(f);
  else state.friends[i] = f;
  changed();
  closeSheet();
  render(true);
});
// Hold a step button to keep walking.
let holding = 0;
$('#steps').addEventListener('pointerdown', (e) => {
  const by = (e.target as Element).closest<HTMLElement>('[data-v]')?.dataset.v;
  if (!by) return;
  clearInterval(holding);
  holding = window.setInterval(() => map?.street.step(+by), 440);
});
for (const end of ['pointerup', 'pointercancel', 'blur'])
  window.addEventListener(end, () => clearInterval(holding));
document.addEventListener('keydown', (e) => {
  if (!$('#sheet').hidden || screen !== 'map' || street === 'off') return;
  if (e.key === 'Escape') return leaveStreet();
  if (street !== 'in' || (e.target as Element).matches('input')) return;
  const k = e.key.toLowerCase();
  const walk = { w: 1, arrowup: 1, s: -1, arrowdown: -1 }[k];
  const turn = { a: -0.2, arrowleft: -0.2, d: 0.2, arrowright: 0.2 }[k];
  if (!walk && !turn) return;
  e.preventDefault();
  if (walk) map?.street.step(walk);
  else map?.street.turn(turn!);
});
document.addEventListener('keydown', (e) => {
  if ($('#sheet').hidden) return;
  if (e.key === 'Escape') closeSheet();
  if (e.key !== 'Tab') return;
  // Keep keyboard focus inside the open sheet.
  const all = [...document.querySelectorAll<HTMLElement>('#sheet .panel :is(button,input,select,a,summary):not([disabled])')];
  const [first, last] = [all[0], all[all.length - 1]];
  if (e.shiftKey && (document.activeElement === first || document.activeElement === $('#sheet .panel'))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});

/* -------------------------------------------------------------------- boot */

$('#mapLogo').innerHTML = logo;
$('#mapBack').innerHTML = icon('back');
$('#mapLayers').innerHTML = icon('layers');
$('#mapLocate').innerHTML = icon('locate');
$('#stepBack').innerHTML = icon('down');
$('#stepOn').innerHTML = icon('up');
$('#streetPhoto').innerHTML = icon('out') + 'Google Street View';
$('#mapLoad').innerHTML = logo + '<span>Preparing the park</span>';
$('#backdrop').style.backgroundImage = `url(${IMAGES.dusk})`;
const tick = () => {
  const d = new Date();
  $('#statusTime').textContent = ((d.getHours() + 11) % 12) + 1 + ':' + String(d.getMinutes()).padStart(2, '0');
};
tick();
setInterval(tick, 10000);
let resizing = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizing);
  resizing = window.setTimeout(() => (screen === 'plan' || screen === 'round') && drawRoute(), 120);
});
if (rounding()) minute = round()?.leave ?? minute;
else if (state.spotId) minute = current().start;
const wanted = location.hash.slice(1) as Screen;
history.replaceState(null, '', location.hash || '#setup');
// A reload in the middle of a walk goes straight back to it.
onWalk = !!state.live && wanted === 'map';
go(['map', 'plan', 'short', 'spot', 'round'].includes(wanted) ? wanted : 'setup');
// Who is signed in, when the app was built with a backend.
C.account().then((email) => {
  signedIn = email;
  if (email && screen === 'setup') render(true);
  if (invite) {
    if (email) joinNow();
    else {
      afterSignIn = joinNow;
      accountSheet('in', 'Sign in or create an account to join the group.');
    }
  } else if (email) startWatch();
});

// The installable app: offline support, and the install button once the browser offers it.
I.setUpInstall(() => {
  if (screen === 'setup') render(true);
});
