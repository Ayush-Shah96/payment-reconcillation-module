import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMemo } from 'react';
export function usePathname() { return useLocation().pathname; }
export function useSearchParams() { const location = useLocation(); return useMemo(() => new URLSearchParams(location.search), [location.search]); }
export function useRouter() { const navigate = useNavigate(); return { push: (url) => navigate(url), replace: (url) => navigate(url, { replace: true }), refresh: () => window.location.reload(), back: () => navigate(-1), forward: () => navigate(1) }; }
export { useParams };
export function redirect(path) { window.location.assign(path); }
