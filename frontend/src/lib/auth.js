import {getUser,clearSession} from './api';
export function currentUser(){return getUser()}
export function logout(){clearSession();window.location.href='/login'}
export function canSee(user,roles){return !!user&&(user.role==='ADMIN'||roles.includes(user.role))}
