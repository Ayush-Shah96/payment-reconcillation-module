"""Send one daily overdue balance reminder per customer. Run from backend via cron/systemd timer."""
from datetime import date,datetime
from email.message import EmailMessage
import smtplib,ssl
from config.settings import settings
from infrastructure.database.session import SessionLocal
from models import Customer,Invoice,Communication,User

def main():
 if not settings.smtp_host or not settings.smtp_from: raise SystemExit('SMTP_HOST and SMTP_FROM must be configured')
 db=SessionLocal()
 try:
  actor=db.query(User).filter_by(role='ADMIN',is_active=True).first() or db.query(User).filter_by(role='ACCOUNTS',is_active=True).first()
  if not actor: raise SystemExit('Create an active Admin or Accounts user first')
  sent=0
  for customer in db.query(Customer).filter(Customer.is_active==True,Customer.email.isnot(None)).all():
   overdue=[i for i in db.query(Invoice).filter_by(customer_id=customer.id).all() if i.due_date and i.due_date<date.today() and i.outstanding>0]
   if not overdue: continue
   subject=f'Overdue payment reminder - {customer.name}'
   already=db.query(Communication).filter(Communication.customer_id==customer.id,Communication.subject==subject,Communication.created_at>=datetime.combine(date.today(),datetime.min.time()),Communication.status=='SENT').first()
   if already: continue
   total=sum((i.outstanding for i in overdue),start=__import__('decimal').Decimal('0.00'))
   lines='\n'.join(f'{i.invoice_number}: {i.outstanding:.2f} (due {i.due_date})' for i in overdue)
   body=f'Dear {customer.name},\n\nOur records show the following invoices are overdue:\n{lines}\n\nTotal overdue: {total:.2f}\nPlease advise your expected payment date.\n\nRegards,\nAccounts Team'
   row=Communication(customer_id=customer.id,channel='EMAIL',recipient=customer.email,subject=subject,body=body,created_by=actor.id,status='QUEUED'); db.add(row); db.flush()
   try:
    msg=EmailMessage(); msg['From']=settings.smtp_from; msg['To']=customer.email; msg['Subject']=subject
    if customer.cc_emails: msg['Cc']=customer.cc_emails
    msg.set_content(body)
    with smtplib.SMTP(settings.smtp_host,settings.smtp_port,timeout=20) as server:
     if settings.smtp_username and settings.smtp_password: server.starttls(context=ssl.create_default_context()); server.login(settings.smtp_username,settings.smtp_password)
     server.send_message(msg)
    row.status='SENT'; sent+=1
   except Exception as exc: row.status='FAILED'; row.error=str(exc)[:1000]
   db.commit()
  print(f'Sent {sent} overdue reminders')
 finally: db.close()
if __name__=='__main__': main()
