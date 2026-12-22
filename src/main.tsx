import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface BoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(err: Error): BoundaryState {
    return { hasError: true, message: err?.message || 'Unexpected rendering error' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Shadow Cricket runtime error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[100dvh] w-full bg-[#090F1B] text-slate-100 flex items-center justify-center p-6">
          <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-[#0F192E] p-6 text-center">
            <h1 className="font-display text-3xl text-white mb-2">Shadow Cricket</h1>
            <p className="text-sm text-slate-300 mb-5">
              Something interrupted loading ({this.state.message}). Tap below to reload cleanly.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-3 rounded-xl bg-[#78FF06] text-[#090F1B] font-bold text-sm cursor-pointer"
            >
              Reload Game
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function syncAppHeight() {
  if (typeof window === 'undefined') return;
  const h = window.visualViewport?.height || window.innerHeight;
  if (h > 0) {
    document.documentElement.style.setProperty('--app-height', `${Math.round(h)}px`);
  }
}

syncAppHeight();
window.addEventListener('resize', syncAppHeight, { passive: true });
window.addEventListener('orientationchange', () => {
  window.setTimeout(syncAppHeight, 120);
}, { passive: true });
window.visualViewport?.addEventListener('resize', syncAppHeight, { passive: true });

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
);
