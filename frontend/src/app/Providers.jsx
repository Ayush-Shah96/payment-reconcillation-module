import React from 'react';
import { SessionProvider } from '@/lib/shared/auth';
import { EffectiveSessionProvider } from '@/lib/shared/effective-session';
import { ToastProvider } from '@/lib/shared/toast';
export default function Providers({ children }) { return <SessionProvider><EffectiveSessionProvider><ToastProvider>{children}</ToastProvider></EffectiveSessionProvider></SessionProvider>; }
