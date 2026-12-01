"""Implemented templates API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Templates'])

@router.get("/templates")
def templates(db: Session = Depends(get_db), user=Depends(_require_user)):
    rows=_rows(db,'''SELECT id,key,name,subject,body,"toTokens" AS "toTokens","ccTokens" AS "ccTokens","isWhatsapp" AS "isWhatsapp",signature,"userId" AS "userId" FROM public."EmailTemplate" WHERE "userId" IN ('',:uid) ORDER BY key''',{"uid":user["id"]})
    return rows

@router.post("/templates")
def save_template(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    key=str(body.get("key") or "").strip()
    if not key: raise HTTPException(400,"Missing key")
    row=_one(db,'SELECT id FROM public."EmailTemplate" WHERE key=:key AND "userId"=:uid LIMIT 1',{"key":key,"uid":user["id"]})
    vals={"key":key,"name":body.get("name") or key,"subject":body.get("subject") or "","body":body.get("body") or "","to":body.get("toTokens") or "","cc":body.get("ccTokens"),"whatsapp":bool(body.get("isWhatsapp",False)),"signature":body.get("signature"),"uid":user["id"]}
    if row:
        db.execute(text('''UPDATE public."EmailTemplate" SET name=:name,subject=:subject,body=:body,"toTokens"=:to,"ccTokens"=:cc,"isWhatsapp"=:whatsapp,signature=:signature,"updatedAt"=now() WHERE id=:id'''),{**vals,"id":row["id"]}); tid=row["id"]
    else:
        tid=_id(); db.execute(text('''INSERT INTO public."EmailTemplate" (id,key,name,subject,body,"toTokens","ccTokens","isWhatsapp","createdAt","updatedAt","userId",signature) VALUES (:id,:key,:name,:subject,:body,:to,:cc,:whatsapp,now(),now(),:uid,:signature)'''),{**vals,"id":tid})
    db.commit(); return _one(db,'SELECT id,key,name,subject,body,"toTokens" AS "toTokens","ccTokens" AS "ccTokens","isWhatsapp" AS "isWhatsapp",signature FROM public."EmailTemplate" WHERE id=:id',{"id":tid})

@router.delete("/templates")
def delete_template(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    key=request.query_params.get("key")
    if not key: raise HTTPException(400,"Missing key")
    r=db.execute(text('DELETE FROM public."EmailTemplate" WHERE key=:key AND "userId"=:uid'),{"key":key,"uid":user["id"]})
    db.commit(); return {"success":True,"deleted":r.rowcount}
