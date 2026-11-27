CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chemical text NOT NULL,
  brand text,
  packaging text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date date NOT NULL DEFAULT current_date,
  product_id uuid NOT NULL,
  location text NOT NULL CHECK (location IN ('addis_ababa','sez_kenya','nairobi_partner')),
  transfer_to_location text CHECK (transfer_to_location IN ('addis_ababa','sez_kenya','nairobi_partner')),
  transaction_type text NOT NULL CHECK (transaction_type IN ('Sales','Purchase','Inter-company transfer','Sample','Damage','Stock Availability')),
  unit text NOT NULL DEFAULT 'kg' CHECK (unit IN ('kg','ton','g','lb','oz','piece','unit')),
  purchase_kg numeric CHECK (purchase_kg >= 0),
  sold_kg numeric CHECK (sold_kg >= 0),
  sample_or_damage_kg numeric CHECK (sample_or_damage_kg >= 0),
  inter_company_transfer_kg numeric CHECK (inter_company_transfer_kg >= 0),
  paired_movement_id uuid REFERENCES public.stock_movements(id) DEFERRABLE INITIALLY DEFERRED,
  reference text,
  remark text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_movements_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id)
);
CREATE INDEX stock_movements_product_id_idx ON public.stock_movements(product_id);
CREATE INDEX stock_movements_paired_idx ON public.stock_movements(paired_movement_id);
CREATE INDEX stock_movements_date_idx ON public.stock_movements(date DESC);
CREATE INDEX stock_movements_location_idx ON public.stock_movements(location);

GRANT SELECT ON public.products, public.stock_movements TO anon, authenticated;
GRANT ALL ON public.products, public.stock_movements TO service_role;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Demo read products" ON public.products FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Demo read movements" ON public.stock_movements FOR SELECT TO anon, authenticated USING (true);

CREATE VIEW public.stock_balance_by_location WITH (security_invoker = true) AS
WITH s AS (
  SELECT location,
    CASE transaction_type
      WHEN 'Purchase' THEN coalesce(purchase_kg,0)
      WHEN 'Stock Availability' THEN coalesce(purchase_kg,0)
      WHEN 'Sales' THEN -coalesce(sold_kg,0)
      WHEN 'Sample' THEN -coalesce(sample_or_damage_kg,0)
      WHEN 'Damage' THEN -coalesce(sample_or_damage_kg,0)
      WHEN 'Inter-company transfer' THEN
        CASE WHEN transfer_to_location IS NOT NULL THEN -coalesce(inter_company_transfer_kg,0)
             ELSE coalesce(inter_company_transfer_kg,0) END
      ELSE 0 END AS delta
  FROM public.stock_movements)
SELECT location, sum(delta) AS net_kg,
  sum(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS inflow_kg,
  sum(CASE WHEN delta < 0 THEN -delta ELSE 0 END) AS outflow_kg,
  count(*) AS movement_count
FROM s GROUP BY location;
GRANT SELECT ON public.stock_balance_by_location TO anon, authenticated, service_role;

CREATE FUNCTION public.insert_intercompany_transfer(
  p_product_id uuid, p_date date, p_source_location text, p_destination_location text,
  p_quantity_kg numeric, p_unit text DEFAULT 'kg', p_reference text DEFAULT NULL, p_remark text DEFAULT NULL)
RETURNS TABLE(source_id uuid, destination_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_src uuid := gen_random_uuid(); v_dst uuid := gen_random_uuid();
BEGIN
  IF p_quantity_kg IS NULL OR p_quantity_kg <= 0 THEN RAISE EXCEPTION 'Quantity must be greater than zero'; END IF;
  IF p_source_location = p_destination_location THEN RAISE EXCEPTION 'Source and destination must differ'; END IF;
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = p_product_id) THEN RAISE EXCEPTION 'Unknown product'; END IF;
  INSERT INTO stock_movements(id,date,product_id,location,transfer_to_location,transaction_type,unit,inter_company_transfer_kg,paired_movement_id,reference,remark)
  VALUES (v_src,p_date,p_product_id,p_source_location,p_destination_location,'Inter-company transfer',p_unit,p_quantity_kg,v_dst,p_reference,p_remark),
         (v_dst,p_date,p_product_id,p_destination_location,NULL,'Inter-company transfer',p_unit,p_quantity_kg,v_src,p_reference,p_remark);
  RETURN QUERY SELECT v_src, v_dst;
END $$;
REVOKE EXECUTE ON FUNCTION public.insert_intercompany_transfer(uuid,date,text,text,numeric,text,text,text) FROM public;
GRANT EXECUTE ON FUNCTION public.insert_intercompany_transfer(uuid,date,text,text,numeric,text,text,text) TO anon, authenticated, service_role;

INSERT INTO public.products(id,chemical,brand,packaging) VALUES
 ('10000000-0000-0000-0000-000000000001','Titanium Dioxide','Kronos 2310','25 kg bag'),
 ('10000000-0000-0000-0000-000000000002','Caustic Soda Flakes','Tata','25 kg bag'),
 ('10000000-0000-0000-0000-000000000003','Hydroxyethyl Cellulose','Natrosol 250','25 kg bag'),
 ('10000000-0000-0000-0000-000000000004','Styrene Acrylic Emulsion','Acronal 296','200 kg drum'),
 ('10000000-0000-0000-0000-000000000005','Calcium Carbonate','Omyacarb 2','50 kg bag'),
 ('10000000-0000-0000-0000-000000000006','Sodium Lauryl Ether Sulfate','Texapon N70','170 kg drum');

INSERT INTO public.stock_movements(date,product_id,location,transaction_type,purchase_kg,reference)
SELECT current_date - 90 + (p*3), ('10000000-0000-0000-0000-00000000000'||p)::uuid, l, 'Purchase', 2000 + p*500, 'PO-'||p||'-'||l
FROM generate_series(1,6) p, unnest(ARRAY['addis_ababa','sez_kenya']) l;

INSERT INTO public.stock_movements(date,product_id,location,transaction_type,sold_kg,reference)
SELECT current_date - 60 + d*4, ('10000000-0000-0000-0000-00000000000'||(1+d%6))::uuid,
  CASE WHEN d%2=0 THEN 'addis_ababa' ELSE 'sez_kenya' END, 'Sales', 150 + d*20, 'INV-'||(1000+d)
FROM generate_series(0,13) d;

INSERT INTO public.stock_movements(date,product_id,location,transaction_type,sample_or_damage_kg,remark)
VALUES (current_date-40,'10000000-0000-0000-0000-000000000001','addis_ababa','Sample',5,'Customer sample'),
       (current_date-25,'10000000-0000-0000-0000-000000000004','sez_kenya','Damage',40,'Drum leak in transit'),
       (current_date-12,'10000000-0000-0000-0000-000000000003','addis_ababa','Sample',2,'Lab trial');

SELECT public.insert_intercompany_transfer('10000000-0000-0000-0000-000000000002', current_date-30, 'sez_kenya','nairobi_partner',600,'kg','TR-001','Partner replenishment');
SELECT public.insert_intercompany_transfer('10000000-0000-0000-0000-000000000005', current_date-10, 'addis_ababa','sez_kenya',800,'kg','TR-002',NULL);