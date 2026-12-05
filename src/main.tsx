import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { registerAppServiceWorker } from './lib/pushClient.ts';

void registerAppServiceWorker();

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data as { type?: string; url?: string } | null;
    if (data?.type === 'bawsala:push-navigate' && typeof data.url === 'string') {
      window.dispatchEvent(
        new CustomEvent('bawsala:push-navigate', { detail: { url: data.url } })
      );
    }
  });
}

createRoot(document.getElementById('root')!).render(<App />);

