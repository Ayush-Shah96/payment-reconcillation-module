const API=import.meta.env.VITE_API_URL||'/api';
export function token(){return localStorage.getItem('collection_token')}
export function setSession(t,u){localStorage.setItem('collection_token',t);localStorage.setItem('collection_user',JSON.stringify(u))}
export function clearSession(){localStorage.removeItem('collection_token');localStorage.removeItem('collection_user')}
export function getUser(){try{const user=JSON.parse(localStorage.getItem('collection_user')||'null');if(!user?.username){clearSession();return null}return user}catch{clearSession();return null}}
export async function request(path,options={}){const headers={...(options.headers||{})}; if(token())headers.Authorization=`Bearer ${token()}`; if(options.body && !(options.body instanceof FormData))headers['Content-Type']='application/json'; const res=await fetch(`${API}${path}`,{...options,headers}); const data=await res.json().catch(()=>({detail:'Unexpected server response'})); if(!res.ok)throw new Error(data.detail||`Request failed (${res.status})`); return data}
export const api={get:(p)=>request(p),post:(p,b)=>request(p,{method:'POST',body:b instanceof FormData?b:JSON.stringify(b)}),put:(p,b)=>request(p,{method:'PUT',body:JSON.stringify(b)}),patch:(p,b)=>request(p,{method:'PATCH',body:JSON.stringify(b)})};
