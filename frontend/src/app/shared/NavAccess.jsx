import { createContext, useContext } from 'react';

/* Tab access of the logged-in person, shared by the sidebar, the hub tab bars and the global search. */
export const NavAccessContext = createContext({ loaded: false, canAccess: () => false, isSuperAdmin: false, sidebarVisibility: {}, role: '' });
export const useNavAccess = () => useContext(NavAccessContext);
