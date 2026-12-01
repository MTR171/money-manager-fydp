import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { I18nProvider } from './i18n/I18nContext.jsx'
import './index.css'

if ('serviceWorker' in navigator) {
  import('virtual:pwa-register').then(({ registerSW }) => {
    registerSW({
      onNeedRefresh() {
        console.info('[PWA] New content available, will update on next reload.');
      },
      onOfflineReady() {
        console.info('[PWA] App ready to work offline.');
      },
      onRegistered(registration) {
        console.info('[PWA] Service worker registered:', registration?.scope);
      },
      onRegisterError(error) {
        console.error('[PWA] Service worker registration failed:', error);
      },
    });
  }).catch((err) => {
    console.info('[PWA] Service worker module not available in this environment.', err?.message);
  });
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </React.StrictMode>,
)
