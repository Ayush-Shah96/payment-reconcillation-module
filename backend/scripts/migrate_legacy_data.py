"""Starter adapter for importing a legacy export CSV set into this schema.
Export customers.csv and invoices.csv from the legacy database first; this script
uses the supported upload endpoints rather than guessing at undocumented columns.
"""
import argparse, requests
p=argparse.ArgumentParser(); p.add_argument('--base-url',required=True); p.add_argument('--token',required=True); p.add_argument('--customers'); p.add_argument('--invoices'); a=p.parse_args()
h={'Authorization':f'Bearer {a.token}'}
for kind,path in [('customers',a.customers),('invoices',a.invoices)]:
 if path:
  with open(path,'rb') as f: r=requests.post(f'{a.base_url}/api/uploads/{kind}',headers=h,files={'file':f})
  r.raise_for_status(); print(kind,r.json())
