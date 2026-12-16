-- TEMPLATE ONLY: replace the email addresses with real Corporate User.email values.
-- Run after 20261216_sales_tracker.sql. Re-running safely updates role/name.
INSERT INTO public.sales_roles(user_id,display_name,role)
SELECT u.id, v.display_name, v.role
FROM (VALUES
 ('superadmin@yourcompany.com','Aashil','super_admin'),
 ('admin1@yourcompany.com','Dharmesh','admin'),
 ('admin2@yourcompany.com','Shruti','admin'),
 ('sales1@yourcompany.com','Umang','salesperson'),
 ('sales2@yourcompany.com','Hiten','salesperson'),
 ('sales3@yourcompany.com','Prachi','salesperson'),
 ('sales4@yourcompany.com','Keval','salesperson'),
 ('sales5@yourcompany.com','Neel','salesperson'),
 ('sales6@yourcompany.com','Yogesh','salesperson')
) AS v(email,display_name,role)
JOIN public."User" u ON lower(u.email)=lower(v.email)
ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,role=excluded.role;

-- Link customer owner labels to salesperson Corporate accounts.
UPDATE public.sales_customer c
SET salesperson_id=r.user_id, owner_label=NULL, updated_at=now()
FROM public.sales_roles r
WHERE r.role='salesperson' AND c.salesperson_id IS NULL
  AND lower(r.display_name)=lower(c.owner_label);

-- Check the assignment distribution before go-live.
SELECT r.display_name,r.role,count(c.id) AS active_customers
FROM public.sales_roles r LEFT JOIN public.sales_customer c
 ON c.salesperson_id=r.user_id AND c.active
GROUP BY r.display_name,r.role ORDER BY r.role,r.display_name;
