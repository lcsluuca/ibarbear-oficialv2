import { useCallback, useEffect, useState } from 'react';

export interface RouteState {
  pathname: string;
  search: string;
  params: URLSearchParams;
}

function readLocation(): RouteState {
  const pathname = window.location.pathname || '/';
  const search = window.location.search || '';
  return { pathname, search, params: new URLSearchParams(search) };
}

export function useRouter() {
  const [route, setRoute] = useState<RouteState>(readLocation);

  useEffect(() => {
    const onPop = () => setRoute(readLocation());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const url = new URL(to, window.location.origin);
    if (options?.replace) {
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    } else {
      window.history.pushState({}, '', url.pathname + url.search + url.hash);
    }
    setRoute(readLocation());
    if (!url.hash) {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    } else {
      const target = document.getElementById(url.hash.slice(1));
      if (target) target.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);

  return { route, navigate };
}
