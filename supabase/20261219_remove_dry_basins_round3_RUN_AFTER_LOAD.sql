-- 2026-12-19: remove 5 more dry DNR basins (see pipeline/regions/mn_not_water.json). 7 basins removed earlier come back
-- by themselves when Load lakes runs, because the wetland inventory maps them as open water.
-- Run AFTER the Load lakes workflow has loaded the new outlines. A row still referenced by a report or markup is kept.
do $$
declare r record;
begin
  for r in select * from (values
  ('mn:09010400'),
  ('mn:27107200'),
  ('mn:38090400'),
  ('mn:49030500'),
  ('mn:72010200')
  ) v(id) loop
    begin
      delete from public.lakes where id = r.id;
    exception when foreign_key_violation then
      raise notice 'kept % (still referenced)', r.id;
    end;
  end loop;
end $$;
select count(*) as lakes_now from public.lakes;
