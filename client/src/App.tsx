import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { PAGE_LOADERS as P } from './lib/routes';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import Landing from './pages/Landing';
import Auth from './pages/Auth';
import Dashboard from './pages/Dashboard';
import NotFound from './pages/NotFound';

const Chat = lazy(P.chat);
const Gallery = lazy(P.gallery);
const ImageStudio = lazy(P.image);
const WebsiteBuilder = lazy(P.website);
const DesignStudio = lazy(P.design);
const VideoStudio = lazy(P.video);
const VideoGenerator = lazy(P.videoAi);
const Office = lazy(P.office);
const WindowsDev = lazy(P.windows);
const CodeWorkspace = lazy(P.code);
const Projects = lazy(P.projects);
const Pricing = lazy(P.pricing);
const Billing = lazy(P.billing);
const Settings = lazy(P.settings);
const Admin = lazy(P.admin);

const Loading = () => <div className="center-screen"><Spinner size={32} /></div>;

function Protected({ children, admin }: { children: ReactNode; admin?: boolean }) {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  if (admin && user.role !== 'admin') return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Auth mode="login" />} />
        <Route path="/register" element={<Auth mode="register" />} />
        <Route element={<Protected><Layout /></Protected>}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/chat" element={<Chat />} />
          <Route path="/gallery" element={<Gallery />} />
          <Route path="/image" element={<ImageStudio />} />
          <Route path="/website" element={<WebsiteBuilder />} />
          <Route path="/design" element={<DesignStudio />} />
          <Route path="/video" element={<VideoStudio />} />
          <Route path="/video-generator" element={<VideoGenerator />} />
          <Route path="/office" element={<Office />} />
          <Route path="/windows" element={<WindowsDev />} />
          <Route path="/code" element={<CodeWorkspace />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/pricing" element={<Pricing />} />
          <Route path="/billing" element={<Billing />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/admin" element={<Protected admin><Admin /></Protected>} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}
