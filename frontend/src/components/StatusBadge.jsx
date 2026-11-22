export default function StatusBadge({value}){const v=(value||'OPEN').toLowerCase().replaceAll('_',' ');return <span className={'status status-'+v.replaceAll(' ','-')}>{v}</span>}
