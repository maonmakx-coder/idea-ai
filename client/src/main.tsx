import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ThemeProvider } from './lib/theme';
import { I18nProvider } from './lib/i18n';
import { ToastProvider } from './lib/toast';
import { DialogProvider } from './lib/dialogs';
import { AuthProvider } from './lib/auth';
import { UsageProvider } from './lib/usage';
import { StatusProvider } from './lib/status';
import { installInteractions } from './lib/fx';
import App from './App';
import './index.css';

installInteractions();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <I18nProvider>
        <ToastProvider>
          <DialogProvider>
            <BrowserRouter>
              <StatusProvider>
                <AuthProvider>
                  <UsageProvider>
                    <App />
                  </UsageProvider>
                </AuthProvider>
              </StatusProvider>
            </BrowserRouter>
          </DialogProvider>
        </ToastProvider>
      </I18nProvider>
    </ThemeProvider>
  </StrictMode>,
);
