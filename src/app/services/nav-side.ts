import { Injectable, signal } from '@angular/core';
import { readSetting, writeSetting } from './local-setting';

export type NavSide = 'left' | 'right';

const NAV_SIDE_KEY = 'fortwo.navSide';

// Which screen edge the phone bar moves to when the phone is turned sideways. Right by default,
// where the right thumb rests.
// Sets the .nav-right class on <html> that the landscape rules in styles.css use.
@Injectable({ providedIn: 'root' })
export class NavSideService {
  readonly side = signal<NavSide>(readSide());

  constructor() {
    this.apply();
  }

  set(side: NavSide) {
    this.side.set(side);
    writeSetting(NAV_SIDE_KEY, side);
    this.apply();
  }

  private apply() {
    document.documentElement.classList.toggle('nav-right', this.side() === 'right');
  }
}

function readSide(): NavSide {
  return readSetting(NAV_SIDE_KEY) === 'left' ? 'left' : 'right';
}
