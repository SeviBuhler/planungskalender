import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { PageHeader } from './page-header';
import { Supabase } from '../../services/supabase';
import { Vault } from '../../features/crypto/vault';

describe('PageHeader', () => {
  it('logs out on this device only', async () => {
    const signOut = vi.fn(async () => ({ error: null }));
    TestBed.configureTestingModule({
      imports: [PageHeader],
      providers: [provideRouter([]), { provide: Supabase, useValue: { client: { auth: { signOut } } } }, { provide: Vault, useValue: {} }],
    });
    const fixture = TestBed.createComponent(PageHeader);
    fixture.componentRef.setInput('title', 'Kalender');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await fixture.componentInstance.logout();
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });
});
