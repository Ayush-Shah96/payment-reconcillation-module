'use client';
import { useState, useEffect } from 'react';
function readCookie(name) {
    const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    return match?.[1] ?? null;
}
export function ImpersonationOverlay() {
    const [active, setActive] = useState(false);
    const [showPopover, setShowPopover] = useState(false);
    const [targetName, setTargetName] = useState('');
    useEffect(() => {
        function check() {
            const id = readCookie('impersonate');
            const name = readCookie('impersonate_name');
            setActive(!!id);
            if (name)
                setTargetName(name);
        }
        check();
        window.addEventListener('collections-impersonation-changed', check);
        return () => window.removeEventListener('collections-impersonation-changed', check);
    }, []);
    useEffect(() => {
        if (showPopover && !readCookie('impersonate'))
            setShowPopover(false);
    }, [showPopover]);
    if (!active)
        return null;
    return (<>
      <button onClick={() => setShowPopover(!showPopover)} className="fixed bottom-4 right-4 z-[100] w-10 h-10 rounded-full bg-amber-500 text-white shadow-lg hover:bg-amber-600 transition-colors flex items-center justify-center cursor-pointer" title="Impersonating a user">
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/>
        </svg>
      </button>

      {showPopover && (<>
          <div className="fixed inset-0 z-[99]" onClick={() => setShowPopover(false)}/>
          <div className="fixed bottom-16 right-4 z-[100] bg-white border border-[#e0ddd4] rounded-xl shadow-xl p-4 w-72 space-y-3">
            <p className="text-[12px] font-semibold text-gray-800">Impersonation Active</p>
            <div className="bg-amber-50 rounded-lg px-3 py-2 space-y-1">
              <div className="flex justify-between text-[11.5px]">
                <span className="text-gray-500">Logged in as:</span>
                <span className="font-medium text-gray-800">SUPER_ADMIN</span>
              </div>
              <div className="flex justify-between text-[11.5px]">
                <span className="text-gray-500">Viewing as:</span>
                <span className="font-medium text-gray-800">{targetName || 'User'}</span>
              </div>
            </div>
            <button onClick={async () => {
                await fetch('/api/auth/impersonate', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'exit' }),
                });
                window.location.reload();
            }} className="w-full px-3 py-2 bg-red-600 hover:bg-red-700 text-white text-[12px] font-medium rounded-lg transition-colors">
              Exit &amp; Return to SUPER_ADMIN View
            </button>
          </div>
        </>)}
    </>);
}
