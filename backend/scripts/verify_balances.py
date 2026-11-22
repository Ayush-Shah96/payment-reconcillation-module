from infrastructure.database.session import SessionLocal
from models import Customer,Invoice

db=SessionLocal()
try:
 for c in db.query(Customer).order_by(Customer.code):
  invoices=db.query(Invoice).filter_by(customer_id=c.id).all(); total=sum(i.outstanding for i in invoices)
  print(f'{c.code}	{c.name}	{total:.2f}	{len(invoices)} invoices')
finally: db.close()
