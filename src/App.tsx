import { useCallback, useEffect, useState } from 'react';
import { Navbar } from './components/Navbar.tsx';
import { SiteFooter } from './components/SiteFooter.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { AdminDashboard } from './pages/AdminDashboard.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { ComplaintsPage } from './pages/ComplaintsPage.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { ProfessionsDirectoryPage } from './pages/ProfessionsDirectoryPage.tsx';
import { ProviderDashboard } from './pages/ProviderDashboard.tsx';
import { SeekerDashboard } from './pages/SeekerDashboard.tsx';

function AppRouter() {
  const { loading } = useAuth();
  const [locationState, setLocationState] = useState<{ path: string; search: string }>(() => ({
    path: window.location.pathname || '/',
    search: window.location.search || '',
  }));

  useEffect(() => {
    const onPopState = () => {
      setLocationState({
        path: window.location.pathname || '/',
        search: window.location.search || '',
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((target: string) => {
    const [withoutHash, hashFragment] = target.split('#');
    const [rawPath, rawSearch] = (withoutHash || '/').split('?');
    const nextPath = rawPath || '/';
    const nextSearch = rawSearch ? `?${rawSearch}` : '';
    const nextUrl = `${nextPath}${nextSearch}${hashFragment ? `#${hashFragment}` : ''}`;
    window.history.pushState({}, '', nextUrl);
    setLocationState({ path: nextPath, search: nextSearch });
    if (hashFragment) {
      setTimeout(() => {
        document.getElementById(hashFragment)?.scrollIntoView({ behavior: 'smooth' });
      }, 120);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  useEffect(() => {
    const onPushNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ url?: string }>).detail;
      if (!detail?.url) return;
      try {
        const parsed = new URL(detail.url, window.location.origin);
        if (parsed.origin !== window.location.origin) return;
        navigate(`${parsed.pathname}${parsed.search}${parsed.hash}`);
      } catch {
        // Ignore invalid URL
      }
    };
    window.addEventListener('bawsala:push-navigate', onPushNavigate);
    return () => window.removeEventListener('bawsala:push-navigate', onPushNavigate);
  }, [navigate]);

  const params = new URLSearchParams(locationState.search);
  const roleParam = params.get('role') === 'seeker' ? 'seeker' : 'provider';
  const resetTokenParam = params.get('token') || '';
  const professionParam = params.get('profession') || '';
  const prefillParam = params.get('prefill') || '';
  const tabParam = params.get('tab') || '';
  const ticketParam = params.get('ticket') || '';

  const renderPage = () => {
    if (
      loading &&
      locationState.path !== '/' &&
      locationState.path !== '/professions' &&
      locationState.path !== '/complaints'
    ) {
      return (
        <div className="mx-auto max-w-4xl px-4 py-20 text-center text-sm text-slate-500">
          جارٍ التحقق من الجلسة...
        </div>
      );
    }

    switch (locationState.path) {
      case '/':
        return <LandingPage initialPrefill={prefillParam} onNavigate={navigate} />;
      case '/professions':
        return (
          <ProfessionsDirectoryPage
            initialProfession={professionParam}
            onNavigate={navigate}
          />
        );
      case '/complaints':
        return <ComplaintsPage initialTicketCode={ticketParam} onNavigate={navigate} />;
      case '/login':
        return <AuthPage mode="login" onNavigate={navigate} />;
      case '/register':
        return <AuthPage mode="register" initialRole={roleParam} onNavigate={navigate} />;
      case '/forgot-password':
        return <AuthPage mode="forgot-password" onNavigate={navigate} />;
      case '/reset-password':
        return <AuthPage mode="reset-password" resetToken={resetTokenParam} onNavigate={navigate} />;
      case '/dashboard':
        return <SeekerDashboard onNavigate={navigate} />;
      case '/provider':
        return <ProviderDashboard initialTab={tabParam} onNavigate={navigate} />;
      case '/admin':
        return <AdminDashboard onNavigate={navigate} />;
      default:
        return <LandingPage initialPrefill={prefillParam} onNavigate={navigate} />;
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col max-sm:overflow-x-hidden">
      <Navbar currentPath={locationState.path} onNavigate={navigate} />
      <main className="flex-1 min-w-0">{renderPage()}</main>
      {locationState.path !== '/admin' && <SiteFooter onNavigate={navigate} />}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppRouter />
    </AuthProvider>
  );
}
