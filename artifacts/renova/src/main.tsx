import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';

import './index.css';

// Public routes are prerendered at build time (src/entry-server.tsx +
// scripts/prerender-meta.mjs) so non-JavaScript fetchers such as
// ChatGPT can read the real page content. createRoot().render()
// replaces that prerendered markup with the live app — deliberately
// not hydrateRoot, so prerendering can never cause hydration
// mismatches and interactive behaviour is unchanged.
createRoot(document.getElementById('root')!, {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
