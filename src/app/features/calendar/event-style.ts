// How an event looks in the calendar views: colours, labels and small badges
import { CalendarEvent, PositionedEvent } from './calendar-layout';
import { CATEGORIES, DEFAULT_DOT, DEFAULT_TILE } from './recurrence';
import { timeInput } from './event-form';

export function tileClass(event: CalendarEvent): string {
  return CATEGORIES.find((c) => c.id === event.category)?.tile ?? DEFAULT_TILE;
}

export function dotClass(event: CalendarEvent): string {
  return CATEGORIES.find((c) => c.id === event.category)?.dot ?? DEFAULT_DOT;
}

export function isBirthday(event: CalendarEvent): boolean {
  return event.category === 'birthday';
}

// The age a person turns on this occurrence, when the birth year is known
export function age(event: CalendarEvent): number | null {
  if (event.category !== 'birthday' || event.birthYear === null) return null;
  const years = event.start.getFullYear() - event.birthYear;
  return years > 0 ? years : null;
}

export function timeLabel(event: CalendarEvent): string {
  return event.allDay ? 'Ganztägig' : `${timeInput(event.start)}–${timeInput(event.end)}`;
}

/** Timed tiles of 30 min or less are too low for two lines, so they show title and time on one line. */
export function isShort(p: PositionedEvent): boolean {
  return p.height <= (30 / 1440) * 100 + 0.001;
}

// Shared event the user does not take part in: shown dimmed with the badge "Info"
export function isInfo(event: CalendarEvent, userId: string | null): boolean {
  return !!event.householdId && !!userId && !!event.participants && !event.participants.includes(userId);
}
