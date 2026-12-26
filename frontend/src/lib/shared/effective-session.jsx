'use client';
import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useSession } from 'next-auth/react';
const EffectiveSessionContext = createContext({
    effectiveUser: null,
    isImpersonating: false,
    realRole: undefined,
});
function readCookie(name) {
    const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    return match?.[1] ?? null;
}
export function EffectiveSessionProvider({ children }) {
    const { data: session } = useSession();
    const [effectiveUser, setEffectiveUser] = useState(null);
    const [isImpersonating, setIsImpersonating] = useState(false);
    const check = useCallback(() => {
        const userId = readCookie('impersonate');
        const userName = readCookie('impersonate_name');
        const userRole = readCookie('impersonate_role');
        const active = Boolean(userId && userRole);
        setIsImpersonating(previous => previous === active ? previous : active);
        const nextUser = active ? { id: userId, name: userName, email: '', role: userRole } : null;
        setEffectiveUser(previous => {
            if (!previous && !nextUser) return previous;
            if (previous && nextUser && previous.id === nextUser.id && previous.name === nextUser.name && previous.role === nextUser.role) return previous;
            return nextUser;
        });
    }, []);
    useEffect(() => {
        check();
        // Impersonation is changed by a full navigation/reload in this app.
        // Listen for same-page updates without polling and re-rendering the entire shell.
        window.addEventListener('collections-impersonation-changed', check);
        return () => window.removeEventListener('collections-impersonation-changed', check);
    }, [check]);
    return (<EffectiveSessionContext.Provider value={{
            effectiveUser,
            isImpersonating,
            realRole: session?.user?.role,
        }}>
      {children}
    </EffectiveSessionContext.Provider>);
}
export function useEffectiveSession() {
    return useContext(EffectiveSessionContext);
}
