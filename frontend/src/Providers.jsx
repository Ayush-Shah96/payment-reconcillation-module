import React from 'react';
import { SessionProvider } from './compat/auth';
import { EffectiveSessionProvider } from './lib/effective-session';
import { ToastProvider } from './lib/toast';
export default function Providers({ children }) { return <SessionProvider><EffectiveSessionProvider><ToastProvider>{children}</ToastProvider></EffectiveSessionProvider></SessionProvider>; }
