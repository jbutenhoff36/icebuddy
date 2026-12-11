-- 2026-12-10 lake rebuild (river joins, confirmed sewage/treatment lagoons dropped, Warroad harbor added).
-- Run AFTER the Load lakes workflow has loaded the new outlines.
-- Moves anything pointing at a retired lake id to the water body that now holds it, then deletes the retired rows.
-- Dropped lagoons map to null: their row is deleted only if nothing points at it (otherwise it is left alone).
begin;
create temp table lake_remap(old_id text primary key, new_id text) on commit drop;
insert into lake_remap values
  ('mn:87019000', null),
  ('mn:u40376', 'mn:u166111'),
  ('mn:u46170', 'mn:u40621'),
  ('mn:u40478', 'mn:u164772'),
  ('mn:u165649-1', 'mn:u165649'),
  ('mn:u40502', 'mn:u39351'),
  ('mn:u42276', 'mn:u42278'),
  ('mn:u165880', 'mn:u41336'),
  ('mn:u36474', null),
  ('mn:u17000', null),
  ('mn:u47824', 'mn:u41917'),
  ('mn:u166009', 'mn:u50461'),
  ('mn:u39337', 'mn:u166111'),
  ('mn:u43357', 'mn:u50016'),
  ('mn:u40056', 'mn:u165876'),
  ('mn:u165884', 'mn:u39351'),
  ('mn:u125840', null),
  ('mn:u48316', 'mn:u42241'),
  ('mn:u166357', 'mn:u163097'),
  ('mn:u42343', 'mn:u163097-3'),
  ('mn:u42970', 'mn:u161931'),
  ('mn:xc8d5cd2088', null),
  ('mn:u39335', 'mn:u166111'),
  ('mn:u48434', 'mn:u163097'),
  ('mn:u42345', 'mn:u163097-3'),
  ('mn:u166352', 'mn:u166005'),
  ('mn:u42734', 'mn:u42735'),
  ('mn:u48512', 'mn:u163097-5'),
  ('mn:u17128', null),
  ('mn:u42259', 'mn:u34220'),
  ('mn:u42694', 'mn:u49264'),
  ('mn:u48513', 'mn:u163097-5'),
  ('mn:u42394', 'mn:u48748'),
  ('mn:xe9995f6e2d', 'mn:u31767'),
  ('mn:u42291', 'mn:u163097'),
  ('mn:u165658', 'mn:u165890'),
  ('mn:u165883', 'mn:u165876'),
  ('mn:u41984', 'mn:u165878'),
  ('mn:u16873', null),
  ('mn:u48378', 'mn:u42275'),
  ('mn:u42242', 'mn:u42241'),
  ('mn:u42637', 'mn:u49177'),
  ('mn:u164758', 'mn:u163937'),
  ('mn:u36424', null),
  ('mn:u40307', 'mn:u166111'),
  ('mn:u104334', null),
  ('mn:u42508', 'mn:u48788'),
  ('mn:u164715', 'mn:u164709'),
  ('mn:u48377', 'mn:u42275'),
  ('mn:u41339', 'mn:u165878'),
  ('mn:u31087', 'mn:u39351'),
  ('mn:u42341', 'mn:u163097-3'),
  ('mn:u43816', 'mn:u43817'),
  ('mn:u42847', 'mn:u42793'),
  ('mn:u40263', 'mn:u155142'),
  ('mn:u106799', null),
  ('mn:u166363', 'mn:u163097'),
  ('mn:xd7ca5412ec', 'mn:xe11c8ffe8a'),
  ('mn:u164770', 'mn:u165889'),
  ('mn:u42759', 'mn:u42500'),
  ('mn:u36682', null),
  ('mn:u42616', 'mn:u42620'),
  ('mn:u166359', 'mn:u163097'),
  ('mn:u17046', null),
  ('mn:u121324', null),
  ('mn:u48438', 'mn:u163097'),
  ('mn:u42235', 'mn:u165875'),
  ('mn:u48626', 'mn:u163097-3'),
  ('mn:u36496', null),
  ('mn:xa98d185b79', null),
  ('mn:u48027', 'mn:u42059'),
  ('mn:u45924', 'mn:u163097-1'),
  ('mn:u40409', 'mn:u29460'),
  ('mn:u164767', 'mn:u164765'),
  ('mn:u48388', 'mn:u42278'),
  ('mn:x46c07409b2', 'mn:u165876'),
  ('mn:u5458', 'mn:u29490'),
  ('mn:u42501', 'mn:u42500'),
  ('mn:u166361', 'mn:u166362'),
  ('mn:u42427', 'mn:u164764'),
  ('mn:u41335', 'mn:u41336'),
  ('mn:u42796', 'mn:u42797'),
  ('mn:u128745', null),
  ('mn:u165881', 'mn:u43850'),
  ('mn:u40379', 'mn:u163097-1'),
  ('mn:u16927', null),
  ('mn:u17067', null),
  ('mn:u42289', 'mn:u163097'),
  ('mn:u164763', 'mn:u42625'),
  ('mn:u165637', 'mn:u165608'),
  ('mn:u166358', 'mn:u163097'),
  ('mn:u45371', 'mn:u163097-1'),
  ('mn:u47922', 'mn:u165878'),
  ('mn:u42791', 'mn:u42788'),
  ('mn:u42680', 'mn:u42679'),
  ('mn:u17110', null),
  ('mn:u165951', 'mn:u165950'),
  ('mn:u48420', 'mn:u163097'),
  ('mn:u40389', 'mn:u166111'),
  ('mn:u42382-1', 'mn:u42382'),
  ('mn:u42382-2', 'mn:u42382');
do $$
declare t record;
begin
  for t in select c.table_schema, c.table_name from information_schema.columns c
           join information_schema.tables tb on tb.table_schema=c.table_schema and tb.table_name=c.table_name and tb.table_type='BASE TABLE'
           where c.column_name='lake_id' and c.table_schema in ('public','private') loop
    execute format('update %I.%I x set lake_id = r.new_id from lake_remap r where x.lake_id = r.old_id and r.new_id is not null', t.table_schema, t.table_name);
  end loop;
end $$;
do $$
declare r record;
begin
  for r in select old_id from lake_remap loop
    begin
      delete from public.lakes where id = r.old_id;
    exception when foreign_key_violation then
      raise notice 'kept % (still referenced)', r.old_id;
    end;
  end loop;
end $$;
commit;
