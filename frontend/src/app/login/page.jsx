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

    return (<div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-900 to-slate-700">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-2xl shadow-2xl p-8">
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-blue-600 mb-4">
              <svg className="w-9 h-9 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/>
              </svg>
            </div>
            <h1 className="text-2xl font-bold text-gray-900">{companyName}</h1>
            <p className="text-sm text-gray-500 mt-1">Collections Management System</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5" autoComplete="on">
            <div>
              <label htmlFor="login-identifier" className="block text-sm font-medium text-gray-700 mb-1">Email or Username</label>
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
                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="you@company.com or username"
              />
            </div>
            <div>
              <label htmlFor="login-password" className="block text-sm font-medium text-gray-700 mb-1">Password</label>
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
                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="••••••••"
              />
            </div>

            {error && (<div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-2.5 rounded-lg">{error}</div>)}

            <button type="submit" disabled={loading} className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white font-semibold py-2.5 px-4 rounded-lg transition-colors text-sm">
              {loading ? 'Signing in…' : 'Sign In'}
            </button>
          </form>

          <p className="text-center text-xs text-gray-400 mt-6">{companyName} · Collections Management System</p>
        </div>
      </div>
    </div>);
}
