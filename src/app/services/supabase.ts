import { Injectable, signal } from '@angular/core';
import { createClient, SupabaseClient, Session } from '@supabase/supabase-js';
import { environment } from '../../environments/environments';
import { SecondFactor, TrustState, trustState } from '../features/auth/trust';
import { retryFutureJwt, sharedRenewal } from './future-jwt';

@Injectable({
    providedIn: 'root'
})
export class Supabase {
    private supabase: SupabaseClient;
    currentSession = signal<Session | null>(null);

    // Resolves once the stored session (e.g. after a page reload) has been restored
    readonly sessionReady: Promise<Session | null>;

    constructor () {
        this.supabase = createClient(environment.supabaseUrl, environment.supabaseKey, {
            // Waits out a database clock that runs behind the login server (see future-jwt.ts)
            global: { fetch: retryFutureJwt(sharedRenewal(() => this.renewToken())) },
            // Supabase passkeys are still in beta and have to be switched on in the client
            auth: { experimental: { passkey: true } }
        });

        this.supabase.auth.onAuthStateChange((event, session) => {
            this.currentSession.set(session);
        });

        this.sessionReady = this.supabase.auth.getSession().then(({ data }) => {
            this.currentSession.set(data.session);
            return data.session;
        });
    }

    // A new access token from the login server (used when the stored one is unusable)
    private async renewToken(): Promise<string | null> {
        const { data, error } = await this.supabase.auth.refreshSession();
        if (error) return null;
        return data.session?.access_token ?? null;
    }

    get client(): SupabaseClient {
        return this.supabase;
    }

    // Id of the logged in user, null without login
    async userId(): Promise<string | null> {
        const { data: { session } } = await this.supabase.auth.getSession();
        return session?.user.id ?? null;
    }

    // Whether the stored login may use the app (see features/auth/trust.ts)
    async trust(): Promise<TrustState> {
        const { data: { session } } = await this.supabase.auth.getSession();
        if (!session) return 'none';
        const { data } = await this.supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        return trustState(data?.currentAuthenticationMethods ?? [], await this.secondFactor());
    }

    // The second step the user switched on. The mail code switch lives in app_metadata, which only the
    // server changes (set_mail_code). It wins over an app, like on the server: setting up the app turns it off.
    // Read fresh from the server, since another device may have changed it; offline the stored login counts.
    async secondFactor(): Promise<SecondFactor> {
        const { data: fresh } = await this.supabase.auth.getUser();
        const user = fresh?.user ?? (await this.supabase.auth.getSession()).data.session?.user;
        if (user?.app_metadata?.['mfa_mail'] === true) return 'mail';
        const { data: factors } = await this.supabase.auth.mfa.listFactors();
        return factors?.totp.length ? 'totp' : 'none';
    }

    // Switches the mail code on or off (needs a finished second step)
    async setMailCode(on: boolean): Promise<void> {
        const { error } = await this.supabase.rpc('set_mail_code', { enabled: on });
        if (error) throw new Error(error.message);
        // Only so the stored login shows the new switch; secondFactor() reads it fresh anyway
        await this.supabase.auth.refreshSession().catch(() => undefined);
    }
}
