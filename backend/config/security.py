import base64, hashlib, hmac, json, os, time
from fastapi import HTTPException, status
from .settings import settings

def hash_password(password: str) -> str:
    salt=os.urandom(16); digest=hashlib.pbkdf2_hmac('sha256',password.encode(),salt,240000)
    return 'pbkdf2_sha256$240000$'+base64.urlsafe_b64encode(salt).decode()+'$'+base64.urlsafe_b64encode(digest).decode()
def verify_password(password: str, encoded: str) -> bool:
    try:
        _, rounds, salt, expected=encoded.split('$'); actual=hashlib.pbkdf2_hmac('sha256',password.encode(),base64.urlsafe_b64decode(salt),int(rounds))
        return hmac.compare_digest(actual,base64.urlsafe_b64decode(expected))
    except Exception: return False
def create_token(user_id: str, role: str, token_version: int = 0) -> str:
    payload={'sub':user_id,'role':role,'ver':int(token_version),'exp':int(time.time())+settings.access_token_minutes*60}
    raw=base64.urlsafe_b64encode(json.dumps(payload,separators=(',',':')).encode()).decode().rstrip('=')
    sig=base64.urlsafe_b64encode(hmac.new(settings.secret_key.encode(),raw.encode(),hashlib.sha256).digest()).decode().rstrip('=')
    return raw+'.'+sig
def decode_token(token: str):
    try:
        raw,sig=token.split('.'); expected=base64.urlsafe_b64encode(hmac.new(settings.secret_key.encode(),raw.encode(),hashlib.sha256).digest()).decode().rstrip('=')
        if not hmac.compare_digest(sig,expected): raise ValueError()
        data=json.loads(base64.urlsafe_b64decode(raw+'='*(-len(raw)%4)))
        if data['exp'] < time.time(): raise ValueError()
        return data
    except Exception: raise HTTPException(status_code=401,detail='Invalid or expired session')
