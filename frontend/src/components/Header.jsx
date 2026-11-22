import {useEffect,useState} from 'react';
import {Bell,LogOut} from 'lucide-react';
import {getUser,api} from '../lib/api';
import {logout} from '../lib/auth';
export default function Header(){
 const u=getUser(),[open,setOpen]=useState(false),[items,setItems]=useState([]);
 async function load(){try{setItems(await api.get('/notifications'))}catch{}}
 useEffect(()=>{load()},[]);
 async function mark(id){try{await api.post(`/notifications/${id}/read`,{});await load()}catch{}}
 const unread=items.filter(x=>!x.read).length;
 return <header className="topbar"><div className="topbar-left"><span className="mobile-brand">C9 CORPORATE</span><span className="breadcrumb">Workspace <b>/</b> Sales &amp; Accounts operations</span></div><div className="topbar-right"><div className="notification-wrap"><button className="icon-button notification-button" title="Notifications" onClick={()=>{setOpen(!open);if(!open)load()}}><Bell size={18}/>{unread>0&&<span className="notification-count">{unread>9?'9+':unread}</span>}</button>{open&&<div className="notification-menu"><div className="notification-heading"><b>Notifications</b><button onClick={load}>Refresh</button></div>{items.length?items.map(n=><button key={n.id} className={`notification-item ${n.read?'read':''}`} onClick={()=>mark(n.id)}><b>{n.title}</b><span>{n.message}</span><small>{n.created_at?.slice(0,16).replace('T',' ')}</small></button>):<p className="muted">No notifications yet.</p>}</div>}</div><div className="user-chip"><div className="avatar">{u?.username?.slice(0,1)||'U'}</div><div className="user-meta"><b>{u?.username}</b><small>{u?.role}</small></div></div><button className="icon-button" onClick={logout} title="Sign out"><LogOut size={18}/></button></div></header>
}
