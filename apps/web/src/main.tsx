import { Component, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import App from './App.tsx';
import './index.css';
import { installRipple } from './ripple.ts';

// Bolha em todos os toques do site (uma vez só, para todas as telas).
installRipple();

// Rede de segurança: um erro inesperado de tela vira uma mensagem clara, nunca uma página em branco.
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 480, margin: '15vh auto', padding: 16 }}>
        <h1 style={{ fontSize: 24 }}>Algo deu errado nesta tela.</h1>
        <p>Seus dados estão salvos. Recarregue a página para continuar.</p>
        <button type="button" onClick={() => location.reload()} style={{ marginTop: 12, minHeight: 48, padding: '0 20px', fontSize: 16 }}>Recarregar</button>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);
