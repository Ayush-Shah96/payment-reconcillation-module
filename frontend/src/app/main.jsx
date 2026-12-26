import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import '@/component/index.css';

// Local diagnostics only: surface browser main-thread stalls in DevTools.
if (typeof window !== 'undefined' && 'PerformanceObserver' in window && !window.__collectionsLongTaskObserver) {
  try {
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.duration >= 200) console.warn(`[Collections performance] Main-thread task ${Math.round(entry.duration)}ms`, entry);
      }
    });
    observer.observe({ type: 'longtask', buffered: true });
    window.__collectionsLongTaskObserver = observer;
  } catch { /* Long Task API is not available in every browser. */ }
}
class RootErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error, info) { console.error('Collections application failed to start:', error, info); }
  render() {
    if (this.state.failed) return <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, fontFamily: 'system-ui, sans-serif', background: '#f4f3ef' }}><section style={{ maxWidth: 560, padding: 28, border: '1px solid #ddd8ca', borderRadius: 14, background: '#fff' }}><h1 style={{ fontSize: 20, fontWeight: 700, color: '#9f1239' }}>Collections could not be displayed</h1><p style={{ marginTop: 10, color: '#52525b' }}>The application encountered an unexpected error. Your saved browser data has not been deleted. Reload the page; if the problem continues, contact your administrator and share the browser console error.</p><button style={{ marginTop: 18, padding: '9px 16px', borderRadius: 8, color: '#fff', background: '#1b4f99' }} onClick={() => window.location.reload()}>Reload application</button></section></main>;
    return this.props.children;
  }
}
const rootNode = document.getElementById('root');
if (rootNode) createRoot(rootNode).render(<RootErrorBoundary><React.StrictMode><App/></React.StrictMode></RootErrorBoundary>);
else console.error('Collections boot failed: #root element was not found.');
