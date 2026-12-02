import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
const AuthContext = createContext({ data: null, status: 'unauthenticated', refresh: () => {} });
const API = import.meta.env.VITE_API_URL || '/api';
const TOKEN_KEY = 'collections_access_token'; const USER_KEY = 'collections_user';

// NextAuth used to attach the session cookie automatically. The Vite/Python
// conversion uses a bearer token instead, so preserve the old fetch call sites
// and transparently attach the token to every /api request.
if (typeof window !== 'undefined' && !window.__collectionsFetchPatched) {
 const nativeFetch = window.fetch.bind(window);
 window.fetch = (input, init = {}) => {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  const sameApi = url.startsWith('/api/') || url.startsWith(`${window.location.origin}/api/`) || (API.startsWith('http') && url.startsWith(`${API}/`));
  if (!sameApi) return nativeFetch(input, init);
  const headers = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
  const token = window.localStorage.getItem(TOKEN_KEY);
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  return nativeFetch(input, { ...init, headers, credentials: 'same-origin' });
 };
 window.__collectionsFetchPatched = true;
}
function readUser() { try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch { return null; } }
export function SessionProvider({ children }) {
 const [user,setUser]=useState(readUser); const [status,setStatus]=useState(localStorage.getItem(TOKEN_KEY)?'loading':'unauthenticated');
 const refresh=async()=>{const token=localStorage.getItem(TOKEN_KEY);if(!token){setUser(null);setStatus('unauthenticated');return;}try{const res=await fetch(`${API}/auth/me`,{headers:{Authorization:`Bearer ${token}`}});if(!res.ok)throw new Error();const me=await res.json();const next={id:me.id,username:me.username||me.name,name:me.name||me.username,role:me.role,email:me.email};localStorage.setItem(USER_KEY,JSON.stringify(next));setUser(next);setStatus('authenticated');}catch{localStorage.removeItem(TOKEN_KEY);localStorage.removeItem(USER_KEY);setUser(null);setStatus('unauthenticated');}};
 useEffect(()=>{refresh();const listener=()=>{setUser(readUser());setStatus(localStorage.getItem(TOKEN_KEY)?'authenticated':'unauthenticated');refresh();};window.addEventListener('collections-auth-changed',listener);return()=>window.removeEventListener('collections-auth-changed',listener);},[]);
 const value=useMemo(()=>({data:user?{user}:null,status,refresh}),[user,status]);return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
export function useSession(){return useContext(AuthContext)}
export async function signIn(_provider,options={}){try{const res=await fetch(`${API}/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:options.login||options.username||options.email,email:options.email,password:options.password})});const data=await res.json().catch(()=>({}));if(!res.ok)return{error:data.detail||'Invalid credentials'};localStorage.setItem(TOKEN_KEY,data.access_token);localStorage.setItem(USER_KEY,JSON.stringify(data.user));window.dispatchEvent(new Event('collections-auth-changed'));return{error:null,ok:true};}catch(e){return{error:e.message||'Unable to connect to server'}}}
export async function signOut(options={}){try{if(document.cookie.includes('impersonate=')){await fetch(`${API}/auth/impersonate`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'exit'})});}}catch{}localStorage.removeItem(TOKEN_KEY);localStorage.removeItem(USER_KEY);window.dispatchEvent(new Event('collections-auth-changed'));window.location.replace(new URL('/login', window.location.origin).toString());return{ok:true}}
