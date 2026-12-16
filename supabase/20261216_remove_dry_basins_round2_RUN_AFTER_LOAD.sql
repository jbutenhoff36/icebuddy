-- 2026-12-16: remove more dry DNR basins (fields, meadows, woods) that read as partly wet on a flood-year NAIP photo.
-- See pipeline/regions/mn_not_water.json. Run AFTER the Load lakes workflow has loaded the new outlines.
-- A row still referenced by a report or markup is kept.
do $$
declare r record;
begin
  for r in select * from (values
  ('mn:04021000'),
  ('mn:04046500'),
  ('mn:04060900'),
  ('mn:04061300'),
  ('mn:15044000'),
  ('mn:31111700'),
  ('mn:45005700'),
  ('mn:45014400'),
  ('mn:45016900'),
  ('mn:68013500'),
  ('mn:u119503'),
  ('mn:u120292'),
  ('mn:u120542'),
  ('mn:u120699'),
  ('mn:u120701'),
  ('mn:u129529'),
  ('mn:u129647'),
  ('mn:u130268'),
  ('mn:u130379')
  ) v(id) loop
    begin
      delete from public.lakes where id = r.id;
    exception when foreign_key_violation then
      raise notice 'kept % (still referenced)', r.id;
    end;
  end loop;
end $$;
select count(*) as lakes_now from public.lakes;
