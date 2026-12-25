import { Component, input } from '@angular/core';
import { CalendarEvent } from '../../features/calendar/calendar-layout';
import { age, isBirthday } from '../../features/calendar/event-style';
import { BirthdayIcon } from '../../components/birthday-icon/birthday-icon';

// Title of an event in a calendar tile: series arrow or birthday cake, "Info" badge for shared
// events the user does not take part in, and the age on birthdays when asked for
@Component({
  selector: 'app-event-label',
  imports: [BirthdayIcon],
  host: { style: 'display: contents' },
  template: `@if (event().seriesId && !birthday()) {↻ }@if (birthday()) {<app-birthday-icon class="mr-0.5" />}@if (info()) {<span [class]="'mr-0.5 rounded bg-white/80 px-1 text-[10px] font-semibold' + (infoOnPhone() ? '' : ' max-md:hidden')">Info</span>}{{ event().title }}@if (withAge() && years(); as a) {<span class="opacity-70"> {{ a }}</span>}`,
})
export class EventLabel {
  readonly event = input.required<CalendarEvent>();
  readonly info = input(false);
  readonly withAge = input(false);
  // Narrow month cells on phones: the badge would leave no room for the title, the outline marks the event
  readonly infoOnPhone = input(true);

  birthday() {
    return isBirthday(this.event());
  }

  years() {
    return age(this.event());
  }
}
