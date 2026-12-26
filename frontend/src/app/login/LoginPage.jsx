'use client';
import { useState, useEffect } from 'react';
import { signIn, useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';

export default function LoginPage() {
    const router = useRouter();
    const { refresh: refreshSession } = useSession();
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [companyName, setCompanyName] = useState('Collections');

    useEffect(() => {
        fetch('/api/settings')
            .then(r => r.ok ? r.json() : {})
            .then((s) => {
                if (s.company_name) setCompanyName(s.company_name);
            })
            .catch(() => { });
    }, []);

    async function handleSubmit(e) {
        e.preventDefault();
        if (loading) return;

        // Read directly from the form. iOS Safari may autofill fields without
        // firing React's onChange handler, leaving controlled state stale.
        const formData = new FormData(e.currentTarget);
        const login = String(formData.get('username') || '').trim();
        const password = String(formData.get('password') || '');

        if (!login || !password) {
            setError('Enter both your email/username and password.');
            return;
        }

        setLoading(true);
        setError('');
        try {
            const result = await signIn('credentials', {
                login,
                password,
                redirect: false,
            });

            if (result?.error || !result?.ok) {
                setError(result?.error || 'Unable to sign in. Please check your details and try again.');
                return;
            }

            // Validate the just-saved bearer token before entering the protected route.
            // This also makes the redirect independent of React state-update timing.
            const sessionReady = await refreshSession();
            if (!sessionReady) {
                setError('Your login was accepted, but the session could not be established. Please try again.');
                return;
            }

            // This is a client-side React Router app: navigate without a hard reload.
            router.replace('/dashboard');
        } catch (err) {
            setError(err?.message || 'Unable to sign in. Please try again.');
        } finally {
            setLoading(false);
        }
    }

    return (<div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#07152f] px-4 py-10">
      <div className="pointer-events-none absolute -left-28 -top-28 h-96 w-96 rounded-full bg-blue-500/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-40 -right-20 h-[30rem] w-[30rem] rounded-full bg-cyan-400/10 blur-3xl" />
      <div className="relative w-full max-w-[430px]">
        <div className="overflow-hidden rounded-3xl border border-white/60 bg-white shadow-[0_30px_90px_rgba(0,0,0,0.35)]">
          <div className="h-1.5 bg-gradient-to-r from-blue-700 via-blue-500 to-cyan-400" />
          <div className="p-8 sm:p-10">
          <div className="text-center mb-8">
            <div className="mx-auto mb-5 inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-[#153f7b] to-[#2875c7] shadow-lg shadow-blue-900/20">
              <svg className="w-9 h-9 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/>
              </svg>
            </div>
            <h1 className="text-[26px] font-bold tracking-tight text-slate-900">{companyName}</h1>
            <p className="mt-1 text-[13px] text-slate-500">Collections Management System</p>
            <p className="mt-3 text-[10px] font-semibold uppercase tracking-[0.2em] text-blue-700">Secure workspace access</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4" autoComplete="on">
            <div>
              <label htmlFor="login-identifier" className="mb-1.5 block text-[12px] font-semibold text-slate-700">Email or Username</label>
              <input
                id="login-identifier"
                name="username"
                type="text"
                defaultValue=""
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="next"
                required
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-[13px] text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:ring-4 focus:ring-blue-100"
                placeholder="you@company.com or username"
              />
            </div>
            <div>
              <label htmlFor="login-password" className="mb-1.5 block text-[12px] font-semibold text-slate-700">Password</label>
              <input
                id="login-password"
                name="password"
                type="password"
                defaultValue=""
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                required
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-[13px] text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:ring-4 focus:ring-blue-100"
                placeholder="••••••••"
              />
            </div>

            {error && (<div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[12px] text-red-700">{error}</div>)}

            <button type="submit" disabled={loading} className="w-full rounded-xl bg-[#174f96] px-4 py-3 text-[13px] font-semibold text-white shadow-md shadow-blue-900/15 transition hover:bg-[#123e78] focus:outline-none focus:ring-4 focus:ring-blue-200 disabled:cursor-not-allowed disabled:opacity-60">
              {loading ? 'Signing in…' : 'Sign In'}
            </button>
          </form>

          <p className="mt-6 text-center text-[11px] text-slate-400">{companyName} · Collections Management System</p>
          </div>
        </div>
        <p className="mt-5 text-center text-[10px] tracking-wide text-white/45">AUTHORISED USERS ONLY</p>
      </div>
    </div>);
}
