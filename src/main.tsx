import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

// Google Maps Platform auth & quota safeguards
(window as unknown as {
  gm_authFailure?: () => void;
  __gmpAuthFailed?: boolean;
  __gmpQuotaExceeded?: boolean;
}).gm_authFailure = () => {
  (window as unknown as { __gmpAuthFailed?: boolean }).__gmpAuthFailed = true;
  window.dispatchEvent(
    new CustomEvent('gmp-auth-error', { detail: { reason: 'gm_authFailure' } })
  );
};

const origConsoleError = console.error;
console.error = (...args: unknown[]) => {
  origConsoleError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (
    msg.includes('OverQuotaMapError') ||
    msg.includes('QuotaExceededError')
  ) {
    (window as unknown as { __gmpQuotaExceeded?: boolean }).__gmpQuotaExceeded =
      true;
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  } else if (
    msg.includes('RefererNotAllowedMapError') ||
    msg.includes('InvalidKeyMapError') ||
    msg.includes('ApiNotActivatedMapError') ||
    msg.includes('MissingKeyMapError') ||
    msg.includes('ApiProjectMapError')
  ) {
    (window as unknown as { __gmpAuthFailed?: boolean }).__gmpAuthFailed = true;
    window.dispatchEvent(
      new CustomEvent('gmp-auth-error', { detail: { reason: msg.slice(0, 120) } })
    );
  }
};

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);

