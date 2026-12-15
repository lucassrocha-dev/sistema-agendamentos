import { Routes, Route, Link } from 'react-router';
import BookingPage from './booking.tsx';
import LandingPage from './landing.tsx';
import MinePage from './mine.tsx';
import PanelPage from './panel.tsx';
import { FullPageMessage } from './ui.tsx';

function Home() {
  return (
    <FullPageMessage title="Agende pelo link da sua empresa">
      <p>Cada estabelecimento tem o próprio endereço de agendamento. Peça o link para o lugar onde você quer marcar.</p>
      {import.meta.env.DEV && (
        <ul className="mt-6 flex flex-col gap-2">
          <li><Link className="underline" to="/studio-aurora">Demonstração: Studio Aurora</Link></li>
          <li><Link className="underline" to="/barbearia-norte">Demonstração: Barbearia Norte</Link></li>
        </ul>
      )}
    </FullPageMessage>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/:slug" element={<LandingPage />} />
      <Route path="/:slug/agendar" element={<BookingPage />} />
      <Route path="/:slug/meus-horarios" element={<MinePage />} />
      <Route path="/:slug/painel" element={<PanelPage />} />
      <Route path="*" element={<FullPageMessage title="Página não encontrada"><Link className="underline" to="/">Voltar ao início</Link></FullPageMessage>} />
    </Routes>
  );
}
