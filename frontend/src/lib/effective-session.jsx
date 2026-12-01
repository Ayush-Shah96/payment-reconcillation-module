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
        if (userId && userRole) {
            setIsImpersonating(true);
            setEffectiveUser({
                id: userId,
                name: userName,
                email: '',
                role: userRole,
            });
        }
        else {
            setIsImpersonating(false);
            setEffectiveUser(null);
        }
    }, []);
    useEffect(() => {
        check();
        const interval = setInterval(check, 2000);
        return () => clearInterval(interval);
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
