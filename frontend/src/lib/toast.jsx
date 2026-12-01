'use client';
import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
const ToastContext = createContext({ toast: () => { }, toastWithUndo: () => { } });
export function useToast() {
    return useContext(ToastContext);
}
export function ToastProvider({ children }) {
    const [toasts, setToasts] = useState([]);
    const dismiss = useCallback((id) => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
    }, []);
    const toast = useCallback((message, type = 'success') => {
        const id = Math.random().toString(36).slice(2);
        setToasts((prev) => [...prev, { id, message, type, ttl: 7000 }]);
        setTimeout(() => dismiss(id), 7000);
    }, [dismiss]);
    const toastWithUndo = useCallback((message, onUndo) => {
        const id = Math.random().toString(36).slice(2);
        setToasts((prev) => [...prev, { id, message, type: 'success', onUndo, undoLabel: 'Undo', ttl: 10000 }]);
        setTimeout(() => dismiss(id), 10000);
    }, [dismiss]);
    return (<ToastContext.Provider value={{ toast, toastWithUndo }}>
      {children}
      <div className="fixed bottom-5 right-5 z-[9999] flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (<ToastItem key={t.id} toast={t} onDismiss={() => dismiss(t.id)}/>))}
      </div>
    </ToastContext.Provider>);
}
function ToastItem({ toast: t, onDismiss }) {
    const [visible, setVisible] = useState(false);
    const [progress, setProgress] = useState(100);
    const startRef = useRef(Date.now());
    useEffect(() => { requestAnimationFrame(() => setVisible(true)); }, []);
    useEffect(() => {
        const interval = setInterval(() => {
            const elapsed = Date.now() - startRef.current;
            setProgress(Math.max(0, 100 - (elapsed / t.ttl) * 100));
        }, 50);
        return () => clearInterval(interval);
    }, [t.ttl]);
    const styles = {
        success: 'bg-[#18181b] text-white',
        error: 'bg-red-600 text-white',
        info: 'bg-[#1b4f99] text-white',
        warning: 'bg-amber-500 text-white',
    };
    const barColors = {
        success: 'bg-green-400',
        error: 'bg-red-300',
        info: 'bg-blue-300',
        warning: 'bg-amber-200',
    };
    const icons = {
        success: '✓', error: '✕', info: 'ℹ', warning: '⚠',
    };
    const secondsLeft = Math.ceil((progress / 100) * (t.ttl / 1000));
    return (<div className={`pointer-events-auto rounded-lg shadow-lg text-[13px] font-medium transition-all duration-200 max-w-sm overflow-hidden ${styles[t.type]} ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}>
      <div className="flex items-center gap-2.5 px-4 py-2.5">
        <span className="text-[15px] leading-none shrink-0">{icons[t.type]}</span>
        <span className="flex-1">{t.message}</span>
        {t.onUndo && (<button onClick={(e) => { e.stopPropagation(); Promise.resolve(t.onUndo?.()).catch(() => { }); onDismiss(); }} className="ml-2 px-3 py-1.5 bg-white text-[#18181b] hover:bg-gray-100 active:bg-gray-200 rounded-md text-[12px] font-bold shrink-0 shadow-sm">
            ↩ Undo {secondsLeft > 0 && secondsLeft <= 10 ? `(${secondsLeft}s)` : ''}
          </button>)}
        <button onClick={onDismiss} className="ml-1 opacity-40 hover:opacity-100 text-[16px] leading-none shrink-0">×</button>
      </div>
      <div className="h-1 bg-white/10">
        <div className={`h-full ${barColors[t.type]} transition-[width] duration-100`} style={{ width: `${progress}%` }}/>
      </div>
    </div>);
}
