import { CanActivateFn } from '@angular/router';
import { inject } from '@angular/core';
import { Supabase } from '../services/supabase'
import { Router } from '@angular/router'
import { DEFAULT_PAGE, safeReturnUrl } from '../features/auth/return-url';

export const authGuard: CanActivateFn = async (route, state) => {
  const supabase = inject(Supabase);
  const router = inject(Router);

  // Logged in, with the second step if the user switched one on; the login page handles the rest
  if (await supabase.trust() === 'trusted') {
    return true;
  }
  // Back to the page asked for after the login, e.g. a link to the shopping list
  const back = safeReturnUrl(state.url);
  return router.createUrlTree(['/login'], back === DEFAULT_PAGE ? {} : { queryParams: { returnUrl: back } });
};
