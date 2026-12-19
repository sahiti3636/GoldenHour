import {
  ArrowDown, ArrowLeft, Download, ArrowRight, ArrowUp, CloudFog, ExternalLink, Moon, Palette, TreePine, Bookmark, CalendarClock, CalendarDays, Check, ChevronLeft, ChevronRight, Clock,
  Flag, Hourglass, Info, Layers, Map as MapIcon, Pause, Play, MapPin, Minus, Navigation, Plus, Share, ShieldCheck, Sun, UserRound, UsersRound, X,
} from 'lucide';

type Node = [string, Record<string, string | number | undefined>][];
const set: Record<string, Node> = {
  up: ArrowUp, down: ArrowDown, download: Download, fog: CloudFog, out: ExternalLink, moon: Moon, look: Palette, pine: TreePine,
  back: ArrowLeft, next: ArrowRight, bookmark: Bookmark, later: CalendarClock, calendar: CalendarDays, check: Check,
  left: ChevronLeft, right: ChevronRight, clock: Clock, flag: Flag, hourglass: Hourglass, info: Info, layers: Layers,
  pin: MapPin, minus: Minus, locate: Navigation, plus: Plus, share: Share, shield: ShieldCheck, sun: Sun,
  person: UserRound, map: MapIcon, pause: Pause, play: Play, people: UsersRound, close: X,
} as Record<string, Node>;

const drawn: Record<string, string> = {
  bench:
    '<path d="M3.5 6.5h17M3.5 10h17M2.5 14h19M5 6v8M19 6v8M5.5 14v5M18.5 14v5"/>',
  run: '<circle cx="15" cy="4.2" r="1.9"/><path d="m5.5 10.5 3-3.2 4.2.5 2.6 3.4 3.4.6M12.7 7.8 10 13l3.8 2.8-.8 5.2M10 13l-1.8 4-4.2.6"/>',
  walk: '<circle cx="12.6" cy="4" r="1.9"/><path d="m8 11.5 1.4-3.2 3-.9 1.9 3.3 2.9 1.2M12.4 7.4l-1.6 6 3.1 3 .9 4.6M10.8 13.4l-1 3.7L7.4 21"/>',
  street: '<circle cx="12" cy="4.600" r="2.300"/><path d="M9 9h6l-.6 5h-1l-.5 4.600h-1.800L10.600 14h-1z"/><path d="M8 16.400c-2.700.500-4.500 1.400-4.500 2.500C3.500 20.600 7.300 22 12 22s8.500-1.400 8.500-3.100c0-1.100-1.800-2-4.500-2.500"/>',
  unsure: '<circle cx="12" cy="12" r="9" stroke-dasharray="4.2 2.9"/>',
  sunrise: '<path d="M2.5 18.5h19M6.5 18.5a5.5 5.5 0 0 1 11 0M12 5.5v3.2M4.6 9.3l2.2 2.2M19.4 9.3l-2.2 2.2M1.8 14.6l2.6.8M22.2 14.6l-2.6.8"/>',
};

export function icon(name: string, cls = '') {
  const body =
    drawn[name] ??
    set[name]
      .map(([tag, a]) => `<${tag} ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`)
      .join('');
  return `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
}

const rays = [-72, -48, -24, 0, 24, 48, 72]
  .map((a) => `<path d="M32 13V${a % 48 ? 7 : 3.5}" transform="rotate(${a} 32 30)"/>`)
  .join('');
export const logo = `<div class="logo"><svg viewBox="0 0 64 32" aria-hidden="true"><g>${rays}</g><path class="disc" d="M19.5 29.5a12.5 12.5 0 0 1 25 0Z"/><path d="M8 30h48"/></svg><span>GoldenHour</span></div>`;
