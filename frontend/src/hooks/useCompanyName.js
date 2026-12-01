import { useState, useEffect } from 'react';
let cached = null;
export function useCompanyName() {
    const [name, setName] = useState(cached ?? '');
    useEffect(() => {
        if (cached !== null) {
            setName(cached);
            return;
        }
        fetch('/api/settings')
            .then((r) => r.json())
            .then((d) => { cached = d.company_name || ''; setName(cached); })
            .catch(() => { });
    }, []);
    return name;
}
