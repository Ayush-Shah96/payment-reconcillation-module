-- Idempotent Sales Tracker role mapping for the confirmed Corporate accounts.
-- Run only after backend/migrations/20261216_sales_tracker.sql.
-- The Corporate User table and its existing roles/passwords are not modified.
BEGIN;
INSERT INTO public.sales_roles (user_id, display_name, role) VALUES
 ('cmp43s0r30000tkrdylrnuie6', 'Aashil', 'super_admin'),
 ('cmp6pbxiu000004l4hql8tppw', 'Dharmesh', 'admin'),
 ('cmvesu9du12hd2k7bf38t4fbg', 'Shruti', 'admin'),
 ('cmrnkq7eq000d04jr0d006olm', 'Hiten', 'salesperson'),
 ('cmrnkq45c000204jr9ivhxybc', 'Keval', 'salesperson'),
 ('cmrnkq5c4000604jrb5fvlbja', 'Neel', 'salesperson'),
 ('cmrnkq3j5000004jrf9hvfp5e', 'Prachi', 'salesperson'),
 ('cmrnkq3uk000104jr3o7z7w4z', 'Umang', 'salesperson'),
 ('cmt1cr6xh000104jrdw01tf2j', 'Yogesh', 'salesperson'),
 ('cmrnkq7p0000e04jrjcrnurc3', 'Atul Gandhi', 'salesperson'),
 ('cmrnkq4g1000304jrfrl3cc54', 'Sayer', 'salesperson'),
 ('cmrnkq6j5000a04jrjtmilri5', 'Sheetal Kamble', 'salesperson')
ON CONFLICT (user_id) DO UPDATE
SET display_name=EXCLUDED.display_name, role=EXCLUDED.role;

-- Safe owner-label linking; Direct is intentionally left unassigned.
UPDATE public.sales_customer c
SET salesperson_id=r.user_id, owner_label=NULL, updated_at=now()
FROM public.sales_roles r
WHERE r.role='salesperson' AND c.salesperson_id IS NULL
  AND lower(trim(c.owner_label))=lower(trim(r.display_name));

SELECT r.display_name, r.role, r.user_id,
       count(c.id) FILTER (WHERE c.active) AS active_customers
FROM public.sales_roles r
LEFT JOIN public.sales_customer c ON c.salesperson_id=r.user_id
GROUP BY r.display_name,r.role,r.user_id
ORDER BY r.role,r.display_name;

SELECT owner_label,count(*) AS customer_count
FROM public.sales_customer
WHERE salesperson_id IS NULL AND owner_label IS NOT NULL
GROUP BY owner_label ORDER BY owner_label;
COMMIT;
