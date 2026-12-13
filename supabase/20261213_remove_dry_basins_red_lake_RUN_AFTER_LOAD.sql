-- 2026-12-13: remove 60 more dry DNR basins around Red Lake (fields, meadows, bog, forest on NAIP near-infrared;
-- see pipeline/regions/mn_not_water.json and pipeline/tools/water_check.py).
-- Run AFTER the Load lakes workflow has loaded the new outlines. A row still referenced by a report or markup is kept.
do $$
declare r record;
begin
  for r in select * from (values
  ('mn:04035400'),
  ('mn:04042400'),
  ('mn:04048700'),
  ('mn:04050000'),
  ('mn:04051300'),
  ('mn:04055400'),
  ('mn:04056900'),
  ('mn:04058800'),
  ('mn:04058900'),
  ('mn:04059300'),
  ('mn:04062400'),
  ('mn:04062600'),
  ('mn:31099800'),
  ('mn:31110000'),
  ('mn:31112000'),
  ('mn:31120200'),
  ('mn:44036000'),
  ('mn:44037300'),
  ('mn:45012500'),
  ('mn:45012600'),
  ('mn:45012900'),
  ('mn:45013100'),
  ('mn:45013300'),
  ('mn:45013500'),
  ('mn:45013800'),
  ('mn:45014100'),
  ('mn:45014200'),
  ('mn:45014900'),
  ('mn:45015500'),
  ('mn:45015700'),
  ('mn:45018000'),
  ('mn:45018100'),
  ('mn:45018600'),
  ('mn:45018900'),
  ('mn:45019400'),
  ('mn:60008600'),
  ('mn:60013500'),
  ('mn:60059600'),
  ('mn:60072500'),
  ('mn:60072700'),
  ('mn:68004800'),
  ('mn:68011000'),
  ('mn:u106455'),
  ('mn:u107730'),
  ('mn:u108921'),
  ('mn:u120517'),
  ('mn:u120519'),
  ('mn:u120528'),
  ('mn:u120745'),
  ('mn:u121028'),
  ('mn:u129602'),
  ('mn:u129622'),
  ('mn:u129626'),
  ('mn:u129628'),
  ('mn:u129629'),
  ('mn:u129773'),
  ('mn:u129823'),
  ('mn:u129825'),
  ('mn:u129828'),
  ('mn:u29418')
  ) v(id) loop
    begin
      delete from public.lakes where id = r.id;
    exception when foreign_key_violation then
      raise notice 'kept % (still referenced)', r.id;
    end;
  end loop;
end $$;
select count(*) as lakes_now from public.lakes;
