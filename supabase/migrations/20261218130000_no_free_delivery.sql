-- Nachtdraken does not offer free delivery: delivery costs are always charged.
-- free_delivery_from_cents = 0 switches the "gratis vanaf" rule off in pricing, and every website text about it
-- disappears (they are only shown when it is above 0). It can be switched on again in Beheer → Instellingen.
update public.delivery_settings set free_delivery_from_cents = 0 where id = 1;
alter table public.delivery_settings alter column free_delivery_from_cents set default 0;
-- The starter discount code that gave free delivery is switched off too (can be re-activated in Beheer → Kortingscodes).
update public.discount_codes set active = false where upper(code) = 'GRATISBEZORGD';
