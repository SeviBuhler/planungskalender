import { Routes } from '@angular/router';
import { authGuard } from './guards/auth-guard';

export const routes: Routes = [
    { path: 'login', loadComponent: () => import('./pages/login/login').then((m) => m.Login) },
    { path: 'signup', loadComponent: () => import('./pages/signup/signup').then((m) => m.Signup) },
    {
        path: 'calendar',
        loadComponent: () => import('./pages/calendar/calendar').then((m) => m.Calendar),
        canActivate: [authGuard]
    },
    {
        path: 'finance',
        loadComponent: () => import('./pages/finance/finance').then((m) => m.Finance),
        canActivate: [authGuard]
    },
    {
        path: 'shopping',
        loadComponent: () => import('./pages/shopping/shopping').then((m) => m.Shopping),
        canActivate: [authGuard]
    },
    {
        path: 'households',
        loadComponent: () => import('./pages/households/households').then((m) => m.Households),
        canActivate: [authGuard]
    },
    {
        path: 'settings',
        loadComponent: () => import('./pages/settings/settings').then((m) => m.Settings),
        canActivate: [authGuard]
    },
    { path: '', redirectTo: 'login', pathMatch: 'full' },
    // Unknown or outdated links open the calendar (or the login, through its guard) instead of a blank page
    { path: '**', redirectTo: 'calendar' }
];
